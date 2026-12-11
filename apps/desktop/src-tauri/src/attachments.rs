//! Removes what a picture says about where, when and with what it was taken before it is sent,
//! losslessly: the compressed pixels are kept byte for byte. JPEG keeps only its structure, the
//! JFIF header (without thumbnail), the ICC colour profile, the Adobe colour marker and, rebuilt
//! alone, the Exif orientation; PNG keeps its critical chunks and an allowlist of colour and
//! animation chunks; WebP loses its EXIF and XMP chunks. Data after the image's end goes too.
//! HEIC keeps its layout: its Exif and XMP items are overwritten with zeros in place. TIFF and
//! videos are sent as they are, and the preview says so.

use std::ops::Range;
use std::path::Path;

use tokio::io::{AsyncRead, AsyncReadExt};

use crate::error::CommandError;

/// The largest picture read into memory to be cleaned.
pub const MAX_PICTURE_BYTES: u64 = 100 * 1024 * 1024;
/// How many leading bytes tell a file's format apart.
pub const SNIFF_BYTES: u64 = 12;

const JPEG_START: [u8; 3] = [0xFF, 0xD8, 0xFF];
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
/// ISO-BMFF major brands of HEIF pictures, AVIF included (same item layout).
const HEIF_BRANDS: [&[u8]; 10] = [
    b"heic", b"heix", b"hevc", b"heim", b"heis", b"hevm", b"hevs", b"mif1", b"msf1", b"avif",
];
const XMP_MIME: &[u8] = b"application/rdf+xml";
/// VP8X flags announcing EXIF and XMP chunks.
const WEBP_METADATA_FLAGS: u8 = 0x08 | 0x04;
const ORIENTATION_TAG: u16 = 0x0112;
const TIFF_SHORT: u16 = 3;
/// Ancillary PNG chunks that only describe colour, transparency, density or animation.
const KEPT_PNG_CHUNKS: [&[u8]; 16] = [
    b"tRNS", b"gAMA", b"cHRM", b"sRGB", b"iCCP", b"sBIT", b"bKGD", b"pHYs", b"hIST", b"sPLT",
    b"cICP", b"mDCV", b"cLLI", b"acTL", b"fcTL", b"fdAT",
];

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
#[error(
    "This picture is damaged, so its location and camera details can't be removed: it wasn't sent."
)]
pub struct Damaged;

/// What a file is, from its first bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Format {
    Jpeg,
    Png,
    Heif,
    WebP,
    /// TIFF (and camera raw files built on it), videos and other ISO-BMFF, QuickTime, Matroska
    /// or AVI media: sent with their metadata.
    Uncleaned,
    Other,
}

fn format(head: &[u8]) -> Format {
    let riff = head.starts_with(b"RIFF");
    if head.starts_with(&JPEG_START) {
        Format::Jpeg
    } else if head.starts_with(&PNG_SIGNATURE) {
        Format::Png
    } else if riff && head.get(8..12) == Some(b"WEBP") {
        Format::WebP
    } else if head.starts_with(b"II*\0")
        || head.starts_with(b"MM\0*")
        || head.starts_with(&[0x1A, 0x45, 0xDF, 0xA3])
        || (riff && head.get(8..12) == Some(b"AVI "))
    {
        Format::Uncleaned
    } else {
        match head.get(4..8) {
            Some(b"ftyp") => match head.get(8..12) {
                Some(brand) if HEIF_BRANDS.contains(&brand) => Format::Heif,
                _ => Format::Uncleaned,
            },
            // QuickTime movies older than the `ftyp` box start with one of these atoms.
            Some(b"moov" | b"mdat" | b"wide") => Format::Uncleaned,
            _ => Format::Other,
        }
    }
}

/// Whether a file starting with `head` leaves Orbit with its location and camera details: a
/// TIFF picture or a video.
pub fn keeps_metadata(head: &[u8]) -> bool {
    format(head) == Format::Uncleaned
}

/// `bytes` without metadata when they are a JPEG, PNG, HEIC or WebP picture, else unchanged.
pub fn without_metadata(bytes: Vec<u8>) -> Result<Vec<u8>, Damaged> {
    match format(&bytes) {
        Format::Jpeg => clean_jpeg(&bytes),
        Format::Png => clean_png(&bytes),
        Format::Heif => clean_heif(bytes),
        Format::WebP => clean_webp(&bytes),
        Format::Uncleaned | Format::Other => Ok(bytes),
    }
}

/// Like [`without_metadata`], with the error the UI shows.
pub fn cleaned(bytes: Vec<u8>) -> Result<Vec<u8>, CommandError> {
    without_metadata(bytes).map_err(|damaged| CommandError::invalid(damaged.to_string()))
}

/// The picture at `path` without metadata, or `None` when the file is not a picture Orbit cleans
/// (then it is sent from disk as is).
pub async fn cleaned_picture(path: &Path) -> Result<Option<Vec<u8>>, CommandError> {
    let mut file = tokio::fs::File::open(path).await?;
    let mut head = Vec::new();
    (&mut file).take(SNIFF_BYTES).read_to_end(&mut head).await?;
    match format(&head) {
        Format::Jpeg | Format::Png | Format::Heif | Format::WebP => {
            cleaned(read_limited(file, head).await?).map(Some)
        }
        Format::Uncleaned | Format::Other => Ok(None),
    }
}

/// `start` followed by the rest of `reader`, refused past [`MAX_PICTURE_BYTES`].
async fn read_limited(
    reader: impl AsyncRead + Unpin,
    start: Vec<u8>,
) -> Result<Vec<u8>, CommandError> {
    let mut bytes = start;
    let room = (MAX_PICTURE_BYTES + 1).saturating_sub(bytes.len() as u64);
    reader.take(room).read_to_end(&mut bytes).await?;
    if bytes.len() as u64 > MAX_PICTURE_BYTES {
        return Err(CommandError::invalid("Pictures over 100 MB can't be sent."));
    }
    Ok(bytes)
}

/// Big-endian reads over a byte slice that fail, rather than panic, past its end.
struct Cursor<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Cursor<'a> {
    fn new(bytes: &'a [u8], at: usize) -> Self {
        Self { bytes, at }
    }

    fn take(&mut self, count: usize) -> Result<&'a [u8], Damaged> {
        let end = self.at.checked_add(count).ok_or(Damaged)?;
        let taken = self.bytes.get(self.at..end).ok_or(Damaged)?;
        self.at = end;
        Ok(taken)
    }

    fn array<const N: usize>(&mut self) -> Result<[u8; N], Damaged> {
        self.take(N)?.try_into().map_err(|_| Damaged)
    }

    fn u8(&mut self) -> Result<u8, Damaged> {
        Ok(self.array::<1>()?[0])
    }

    fn u16(&mut self) -> Result<u16, Damaged> {
        Ok(u16::from_be_bytes(self.array()?))
    }

    fn u32(&mut self) -> Result<u32, Damaged> {
        Ok(u32::from_be_bytes(self.array()?))
    }

    fn u64(&mut self) -> Result<u64, Damaged> {
        Ok(u64::from_be_bytes(self.array()?))
    }

    /// An unsigned integer of `size` bytes, as `iloc` encodes them: 0, 4 or 8.
    fn sized(&mut self, size: u8) -> Result<u64, Damaged> {
        match size {
            0 => Ok(0),
            4 => self.u32().map(u64::from),
            8 => self.u64(),
            _ => Err(Damaged),
        }
    }

    /// A NUL-terminated string, without its NUL.
    fn string(&mut self) -> Result<&'a [u8], Damaged> {
        let rest = self.bytes.get(self.at..).ok_or(Damaged)?;
        let length = rest.iter().position(|&byte| byte == 0).ok_or(Damaged)?;
        let string = self.take(length)?;
        self.take(1)?;
        Ok(string)
    }

    /// A full box's version, its flags skipped.
    fn version(&mut self) -> Result<u8, Damaged> {
        let version = self.u8()?;
        self.take(3)?;
        Ok(version)
    }
}

/// An ISO-BMFF box: its type and where its content lies.
struct Bmff {
    kind: [u8; 4],
    content: Range<usize>,
}

/// The boxes laid end to end in `bytes[range]`.
fn boxes(bytes: &[u8], range: Range<usize>) -> Result<Vec<Bmff>, Damaged> {
    let within = bytes.get(..range.end).ok_or(Damaged)?;
    let mut found = Vec::new();
    let mut at = range.start;
    while at < range.end {
        let mut cursor = Cursor::new(within, at);
        let size = cursor.u32()?;
        let kind = cursor.array::<4>()?;
        let size = match size {
            0 => range.end - at,
            1 => usize::try_from(cursor.u64()?).map_err(|_| Damaged)?,
            size => usize::try_from(size).map_err(|_| Damaged)?,
        };
        if &kind == b"uuid" {
            cursor.take(16)?;
        }
        let end = at.checked_add(size).ok_or(Damaged)?;
        if end > range.end || end < cursor.at {
            return Err(Damaged);
        }
        found.push(Bmff {
            kind,
            content: cursor.at..end,
        });
        at = end;
    }
    Ok(found)
}

/// The one box of `kind` among `boxes`; two are refused.
fn single<'a>(boxes: &'a [Bmff], kind: &[u8; 4]) -> Result<Option<&'a Bmff>, Damaged> {
    let mut matching = boxes.iter().filter(|found| &found.kind == kind);
    let first = matching.next();
    if matching.next().is_some() {
        return Err(Damaged);
    }
    Ok(first)
}

/// The HEIF picture with the bytes of its Exif and XMP items overwritten with zeros: every box,
/// offset and length stays where it was, and the orientation (`irot`/`imir`) is untouched.
fn clean_heif(mut bytes: Vec<u8>) -> Result<Vec<u8>, Damaged> {
    let top = boxes(&bytes, 0..bytes.len())?;
    // Image sequences can carry metadata in their tracks too.
    if single(&top, b"moov")?.is_some() {
        return Err(Damaged);
    }
    let meta = single(&top, b"meta")?.ok_or(Damaged)?;
    let start = meta.content.start.checked_add(4).ok_or(Damaged)?;
    if start > meta.content.end {
        return Err(Damaged);
    }
    let children = boxes(&bytes, start..meta.content.end)?;
    let iinf = single(&children, b"iinf")?.ok_or(Damaged)?;
    let items = metadata_items(&bytes, iinf)?;
    if items.is_empty() {
        return Ok(bytes);
    }
    let iloc = single(&children, b"iloc")?.ok_or(Damaged)?;
    let idat = single(&children, b"idat")?.map(|idat| idat.content.clone());
    for extent in item_extents(&bytes, iloc, &items, idat)? {
        bytes[extent].fill(0);
    }
    Ok(bytes)
}

/// The ids of the Exif and XMP items an `iinf` box lists.
fn metadata_items(bytes: &[u8], iinf: &Bmff) -> Result<Vec<u32>, Damaged> {
    let within = &bytes[..iinf.content.end];
    let mut cursor = Cursor::new(within, iinf.content.start);
    let count = match cursor.version()? {
        0 => u32::from(cursor.u16()?),
        _ => cursor.u32()?,
    };
    let entries = boxes(bytes, cursor.at..iinf.content.end)?;
    if entries.len() != count as usize || entries.iter().any(|entry| &entry.kind != b"infe") {
        return Err(Damaged);
    }
    let mut items = Vec::new();
    for entry in entries {
        let mut cursor = Cursor::new(&bytes[..entry.content.end], entry.content.start);
        let id = match cursor.version()? {
            2 => u32::from(cursor.u16()?),
            3 => cursor.u32()?,
            _ => return Err(Damaged),
        };
        cursor.take(2)?;
        let kind = cursor.array::<4>()?;
        cursor.string()?;
        let xmp = &kind == b"mime" && cursor.string()?.eq_ignore_ascii_case(XMP_MIME);
        if &kind == b"Exif" || xmp {
            items.push(id);
        }
    }
    Ok(items)
}

/// Where the data of `items` lies in the file, from the `iloc` box. Data held elsewhere (another
/// file, another item) or an extent that runs to an unknown end is refused.
fn item_extents(
    bytes: &[u8],
    iloc: &Bmff,
    items: &[u32],
    idat: Option<Range<usize>>,
) -> Result<Vec<Range<usize>>, Damaged> {
    let mut cursor = Cursor::new(&bytes[..iloc.content.end], iloc.content.start);
    let version = cursor.version()?;
    if version > 2 {
        return Err(Damaged);
    }
    let sizes = cursor.u8()?;
    let (offset_size, length_size) = (sizes >> 4, sizes & 0x0F);
    let sizes = cursor.u8()?;
    let base_offset_size = sizes >> 4;
    let index_size = if version == 0 { 0 } else { sizes & 0x0F };
    if [offset_size, length_size, base_offset_size, index_size]
        .iter()
        .any(|size| ![0, 4, 8].contains(size))
    {
        return Err(Damaged);
    }
    let count = match version {
        2 => cursor.u32()?,
        _ => u32::from(cursor.u16()?),
    };
    let mut extents = Vec::new();
    for _ in 0..count {
        let id = match version {
            2 => cursor.u32()?,
            _ => u32::from(cursor.u16()?),
        };
        let method = match version {
            0 => 0,
            _ => cursor.u16()? & 0x0F,
        };
        let data_reference = cursor.u16()?;
        let base = cursor.sized(base_offset_size)?;
        let wanted = items.contains(&id);
        let origin = match (method, &idat) {
            (0, _) => 0..bytes.len(),
            (1, Some(idat)) => idat.clone(),
            _ if wanted => return Err(Damaged),
            _ => 0..0,
        };
        if wanted && data_reference != 0 {
            return Err(Damaged);
        }
        for _ in 0..cursor.u16()? {
            cursor.sized(index_size)?;
            let offset = cursor.sized(offset_size)?;
            let length = cursor.sized(length_size)?;
            if !wanted {
                continue;
            }
            let start = (origin.start as u64)
                .checked_add(base)
                .and_then(|start| start.checked_add(offset))
                .ok_or(Damaged)?;
            let end = start.checked_add(length).ok_or(Damaged)?;
            if length == 0 || end > origin.end as u64 {
                return Err(Damaged);
            }
            let to_index = |at: u64| usize::try_from(at).map_err(|_| Damaged);
            extents.push(to_index(start)?..to_index(end)?);
        }
    }
    Ok(extents)
}

/// The WebP picture without its EXIF and XMP chunks, nor their flags in `VP8X`.
fn clean_webp(bytes: &[u8]) -> Result<Vec<u8>, Damaged> {
    let size = u32::from_le_bytes(
        bytes
            .get(4..8)
            .ok_or(Damaged)?
            .try_into()
            .map_err(|_| Damaged)?,
    );
    let end = usize::try_from(size)
        .ok()
        .and_then(|size| size.checked_add(8))
        .filter(|&end| end <= bytes.len() && end >= 12)
        .ok_or(Damaged)?;
    let mut out = bytes[..12].to_vec();
    let mut at = 12;
    while at < end {
        let header = bytes
            .get(at..at + 8)
            .filter(|_| at + 8 <= end)
            .ok_or(Damaged)?;
        let kind = &header[..4];
        let length = u32::from_le_bytes(header[4..].try_into().map_err(|_| Damaged)?);
        // Chunks are padded to an even length.
        let next = usize::try_from(length)
            .ok()
            .and_then(|length| (at + 8).checked_add(length))
            .and_then(|data_end| data_end.checked_add(data_end % 2))
            .filter(|&next| next <= end)
            .ok_or(Damaged)?;
        match kind {
            b"EXIF" | b"XMP " => {}
            b"VP8X" => {
                let flags_at = out.len() + 8;
                out.extend_from_slice(&bytes[at..next]);
                let flags = out
                    .get_mut(flags_at)
                    .filter(|_| length >= 10)
                    .ok_or(Damaged)?;
                *flags &= !WEBP_METADATA_FLAGS;
            }
            _ => out.extend_from_slice(&bytes[at..next]),
        }
        at = next;
    }
    let riff_size = u32::try_from(out.len() - 8).map_err(|_| Damaged)?;
    out[4..8].copy_from_slice(&riff_size.to_le_bytes());
    Ok(out)
}

fn clean_jpeg(bytes: &[u8]) -> Result<Vec<u8>, Damaged> {
    let mut out = Vec::with_capacity(bytes.len());
    out.extend_from_slice(&bytes[..2]);
    let mut at = 2;
    let mut orientation_kept = false;
    loop {
        if bytes.get(at) != Some(&0xFF) {
            return Err(Damaged);
        }
        // Any number of 0xFF fill bytes may come before a marker.
        while bytes.get(at + 1) == Some(&0xFF) {
            at += 1;
        }
        let marker = *bytes.get(at + 1).ok_or(Damaged)?;
        match marker {
            0xD9 => {
                out.extend_from_slice(&[0xFF, 0xD9]);
                return Ok(out);
            }
            0x01 | 0xD0..=0xD7 => {
                out.extend_from_slice(&[0xFF, marker]);
                at += 2;
                continue;
            }
            _ => {}
        }
        let length = match bytes.get(at + 2..at + 4) {
            Some(&[high, low]) => usize::from(u16::from_be_bytes([high, low])),
            _ => return Err(Damaged),
        };
        let end = at + 2 + length;
        if length < 2 || end > bytes.len() {
            return Err(Damaged);
        }
        let segment = &bytes[at..end];
        let payload = &segment[4..];
        match marker {
            0xE0 if payload.starts_with(b"JFIF\0") && payload.len() >= 14 => {
                out.extend_from_slice(&jfif_without_thumbnail(payload));
            }
            0xE1 if !orientation_kept => {
                let found = payload.strip_prefix(b"Exif\0\0").and_then(orientation);
                if let Some(value) = found {
                    out.extend_from_slice(&exif_with_orientation(value));
                    orientation_kept = true;
                }
            }
            0xE2 if payload.starts_with(b"ICC_PROFILE\0") => out.extend_from_slice(segment),
            0xEE if payload.starts_with(b"Adobe") => out.extend_from_slice(segment),
            0xE0..=0xEF | 0xFE => {}
            _ => out.extend_from_slice(segment),
        }
        at = end;
        if marker == 0xDA {
            let scan_end = entropy_end(bytes, at)?;
            out.extend_from_slice(&bytes[at..scan_end]);
            at = scan_end;
        }
    }
}

/// Where the compressed data starting at `from` ends: at the first 0xFF that is neither a
/// stuffed zero nor a restart marker.
fn entropy_end(bytes: &[u8], from: usize) -> Result<usize, Damaged> {
    let mut at = from;
    loop {
        at += bytes[at..]
            .iter()
            .position(|&byte| byte == 0xFF)
            .ok_or(Damaged)?;
        match bytes.get(at + 1) {
            None => return Err(Damaged),
            Some(0x00 | 0xD0..=0xD7) => at += 2,
            Some(_) => return Ok(at),
        }
    }
}

/// The JFIF header with its optional thumbnail dropped.
fn jfif_without_thumbnail(payload: &[u8]) -> Vec<u8> {
    let mut segment = vec![0xFF, 0xE0, 0, 16];
    segment.extend_from_slice(&payload[..12]);
    segment.extend_from_slice(&[0, 0]);
    segment
}

/// The Exif orientation (2 to 8; 1 is upright and needs no tag) in a TIFF block.
fn orientation(tiff: &[u8]) -> Option<u16> {
    let big_endian = match tiff.get(..4)? {
        b"MM\0*" => true,
        b"II*\0" => false,
        _ => return None,
    };
    let u16_at = |at: usize| -> Option<u16> {
        let bytes: [u8; 2] = tiff.get(at..at.checked_add(2)?)?.try_into().ok()?;
        Some(if big_endian {
            u16::from_be_bytes(bytes)
        } else {
            u16::from_le_bytes(bytes)
        })
    };
    let ifd_bytes: [u8; 4] = tiff.get(4..8)?.try_into().ok()?;
    let ifd = if big_endian {
        u32::from_be_bytes(ifd_bytes)
    } else {
        u32::from_le_bytes(ifd_bytes)
    };
    let ifd = usize::try_from(ifd).ok()?;
    let count = usize::from(u16_at(ifd)?);
    (0..count)
        .find_map(|index| {
            let entry = ifd.checked_add(2 + index * 12)?;
            if u16_at(entry)? == ORIENTATION_TAG && u16_at(entry + 2)? == TIFF_SHORT {
                u16_at(entry + 8)
            } else {
                None
            }
        })
        .filter(|value| (2..=8).contains(value))
}

/// An Exif APP1 segment holding nothing but the orientation.
fn exif_with_orientation(value: u16) -> Vec<u8> {
    let mut segment = vec![0xFF, 0xE1, 0, 34];
    segment.extend_from_slice(b"Exif\0\0MM\0*");
    segment.extend_from_slice(&8u32.to_be_bytes());
    segment.extend_from_slice(&1u16.to_be_bytes());
    segment.extend_from_slice(&ORIENTATION_TAG.to_be_bytes());
    segment.extend_from_slice(&TIFF_SHORT.to_be_bytes());
    segment.extend_from_slice(&1u32.to_be_bytes());
    segment.extend_from_slice(&value.to_be_bytes());
    segment.extend_from_slice(&[0, 0]);
    segment.extend_from_slice(&0u32.to_be_bytes());
    segment
}

fn clean_png(bytes: &[u8]) -> Result<Vec<u8>, Damaged> {
    let mut out = PNG_SIGNATURE.to_vec();
    let mut at = PNG_SIGNATURE.len();
    loop {
        let (length, kind) = match bytes.get(at..at + 8) {
            Some(&[a, b, c, d, ref kind @ ..]) => (u32::from_be_bytes([a, b, c, d]), kind),
            _ => return Err(Damaged),
        };
        // Length, type and CRC take 12 bytes around the data.
        let end = usize::try_from(length)
            .ok()
            .and_then(|length| (at + 12).checked_add(length))
            .filter(|&end| end <= bytes.len())
            .ok_or(Damaged)?;
        let critical = kind[0].is_ascii_uppercase();
        if critical || KEPT_PNG_CHUNKS.contains(&kind) {
            out.extend_from_slice(&bytes[at..end]);
        }
        if kind == b"IEND" {
            return Ok(out);
        }
        at = end;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCAN: &[u8] = &[0x12, 0xFF, 0x00, 0x34, 0xFF, 0xD3, 0x56];

    fn segment(marker: u8, payload: &[u8]) -> Vec<u8> {
        let mut bytes = vec![0xFF, marker];
        bytes.extend_from_slice(&u16::try_from(payload.len() + 2).unwrap().to_be_bytes());
        bytes.extend_from_slice(payload);
        bytes
    }

    /// A little-endian TIFF with GPS and camera tags around the orientation.
    fn camera_exif(orientation: u16) -> Vec<u8> {
        let mut tiff = b"Exif\0\0II*\0".to_vec();
        tiff.extend_from_slice(&8u32.to_le_bytes());
        tiff.extend_from_slice(&3u16.to_le_bytes());
        for (tag, kind, value) in [
            (0x010F_u16, 2_u16, *b"Acme"),
            (
                ORIENTATION_TAG,
                TIFF_SHORT,
                [
                    orientation.to_le_bytes()[0],
                    orientation.to_le_bytes()[1],
                    0,
                    0,
                ],
            ),
            (0x8825, 4, 50u32.to_le_bytes()),
        ] {
            tiff.extend_from_slice(&tag.to_le_bytes());
            tiff.extend_from_slice(&kind.to_le_bytes());
            tiff.extend_from_slice(&1u32.to_le_bytes());
            tiff.extend_from_slice(&value);
        }
        tiff.extend_from_slice(&0u32.to_le_bytes());
        tiff.extend_from_slice(b"GPS 48.8584 N 2.2945 E");
        tiff
    }

    fn jfif_with_thumbnail() -> Vec<u8> {
        let mut payload = b"JFIF\0\x01\x02\x01\0\x48\0\x48".to_vec();
        payload.extend_from_slice(&[1, 1, 0xAA, 0xBB, 0xCC]);
        payload
    }

    fn phone_jpeg(orientation: u16) -> Vec<u8> {
        let mut jpeg = vec![0xFF, 0xD8];
        jpeg.extend(segment(0xE0, &jfif_with_thumbnail()));
        jpeg.extend(segment(0xE1, &camera_exif(orientation)));
        jpeg.extend(segment(
            0xE1,
            b"http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>Paris</x:xmpmeta>",
        ));
        jpeg.extend(segment(0xE2, b"ICC_PROFILE\0\x01\x01profile"));
        jpeg.extend(segment(0xE2, b"MPF\0second picture"));
        jpeg.extend(segment(0xED, b"Photoshop 3.0\0IPTC owner"));
        jpeg.extend(segment(0xEE, b"Adobe\0\x64\0\0\0\0\x01"));
        jpeg.extend(segment(0xFE, b"Taken by Ana"));
        jpeg.extend(segment(0xDB, &[0; 65]));
        jpeg.extend(segment(0xC0, &[8, 0, 1, 0, 1, 1, 1, 0x11, 0]));
        jpeg.extend(segment(0xC4, &[0; 17]));
        jpeg.extend(segment(0xDA, &[1, 1, 0, 0, 0x3F, 0]));
        jpeg.extend_from_slice(SCAN);
        jpeg.extend_from_slice(&[0xFF, 0xD9]);
        jpeg.extend_from_slice(b"appended video with GPS");
        jpeg
    }

    fn contains(haystack: &[u8], needle: &[u8]) -> bool {
        haystack
            .windows(needle.len())
            .any(|window| window == needle)
    }

    fn jpeg_orientation(jpeg: &[u8]) -> Option<u16> {
        let at = jpeg.windows(6).position(|window| window == b"Exif\0\0")?;
        orientation(&jpeg[at + 6..])
    }

    #[test]
    fn a_jpeg_loses_location_camera_owner_and_thumbnails() {
        let clean = without_metadata(phone_jpeg(6)).unwrap();
        for leak in [
            &b"GPS"[..],
            b"Acme",
            b"Paris",
            b"MPF",
            b"IPTC",
            b"Taken by",
            b"appended",
            &[0xAA, 0xBB, 0xCC],
        ] {
            assert!(
                !contains(&clean, leak),
                "{:?} left",
                String::from_utf8_lossy(leak)
            );
        }
        assert!(contains(&clean, b"ICC_PROFILE\0\x01\x01profile"));
        assert!(contains(&clean, b"Adobe"));
        assert!(clean.starts_with(&[0xFF, 0xD8, 0xFF, 0xE0, 0, 16]));
        assert!(clean.ends_with(&[0xFF, 0xD9]));
    }

    #[test]
    fn a_jpeg_keeps_its_orientation_alone() {
        let clean = without_metadata(phone_jpeg(6)).unwrap();
        assert_eq!(jpeg_orientation(&clean), Some(6));
        let exif_start = clean
            .windows(4)
            .position(|w| w == [0xFF, 0xE1, 0, 34])
            .unwrap();
        assert_eq!(
            clean[exif_start..exif_start + 36],
            exif_with_orientation(6)[..]
        );
        let upright = without_metadata(phone_jpeg(1)).unwrap();
        assert!(!contains(&upright, b"Exif"));
    }

    #[test]
    fn a_jpeg_keeps_its_image_data_byte_for_byte() {
        let original = phone_jpeg(3);
        let clean = without_metadata(original.clone()).unwrap();
        let tables_from = |jpeg: &[u8]| jpeg.windows(2).position(|w| w == [0xFF, 0xDB]).unwrap();
        let end_of = |jpeg: &[u8]| jpeg.windows(2).rposition(|w| w == [0xFF, 0xD9]).unwrap() + 2;
        assert_eq!(
            clean[tables_from(&clean)..],
            original[tables_from(&original)..end_of(&original)]
        );
        assert!(contains(&clean, SCAN));
    }

    #[test]
    fn a_progressive_jpeg_is_cleaned_between_its_scans() {
        let mut jpeg = vec![0xFF, 0xD8];
        jpeg.extend(segment(0xDA, &[1, 1, 0, 0, 0x3F, 0]));
        jpeg.extend_from_slice(SCAN);
        jpeg.extend(segment(0xFE, b"comment between scans"));
        jpeg.extend(segment(0xC4, &[0; 17]));
        jpeg.extend(segment(0xDA, &[1, 1, 0, 0, 0x3F, 0]));
        jpeg.extend_from_slice(SCAN);
        jpeg.extend_from_slice(&[0xFF, 0xFF, 0xD9]);
        let clean = without_metadata(jpeg).unwrap();
        assert!(!contains(&clean, b"comment"));
        assert_eq!(clean.windows(SCAN.len()).filter(|w| *w == SCAN).count(), 2);
    }

    #[test]
    fn a_big_endian_orientation_is_read() {
        let tiff = &exif_with_orientation(8)[10..];
        assert_eq!(orientation(tiff), Some(8));
    }

    #[test]
    fn a_damaged_jpeg_is_refused() {
        let whole = phone_jpeg(6);
        let cut_in_scan = whole[..whole.len() - 26].to_vec();
        assert_eq!(without_metadata(cut_in_scan), Err(Damaged));
        let cut_in_segment = whole[..30].to_vec();
        assert_eq!(without_metadata(cut_in_segment), Err(Damaged));
        let mut lying_length = vec![0xFF, 0xD8, 0xFF, 0xE1, 0xFF, 0xFF];
        lying_length.extend_from_slice(b"Exif\0\0");
        assert_eq!(without_metadata(lying_length), Err(Damaged));
        assert_eq!(without_metadata(vec![0xFF, 0xD8, 0xFF]), Err(Damaged));
        assert_eq!(
            without_metadata(vec![0xFF, 0xD8, 0xFF, 0xE1, 0, 1]),
            Err(Damaged)
        );
    }

    #[test]
    fn a_damaged_exif_only_loses_the_orientation() {
        let mut jpeg = vec![0xFF, 0xD8];
        jpeg.extend(segment(0xE1, b"Exif\0\0II*\0\xFF\xFF\xFF\x7F GPS"));
        jpeg.extend(segment(0xDA, &[1, 1, 0, 0, 0x3F, 0]));
        jpeg.extend_from_slice(&[0xFF, 0xD9]);
        let clean = without_metadata(jpeg).unwrap();
        assert!(!contains(&clean, b"GPS"));
        assert!(!contains(&clean, b"Exif"));
    }

    fn chunk(kind: &[u8], data: &[u8]) -> Vec<u8> {
        let mut bytes = u32::try_from(data.len()).unwrap().to_be_bytes().to_vec();
        bytes.extend_from_slice(kind);
        bytes.extend_from_slice(data);
        bytes.extend_from_slice(&[1, 2, 3, 4]);
        bytes
    }

    fn screenshot_png() -> Vec<u8> {
        let mut png = PNG_SIGNATURE.to_vec();
        png.extend(chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]));
        png.extend(chunk(b"eXIf", b"MM\0*GPS"));
        png.extend(chunk(b"iCCP", b"sRGB profile"));
        png.extend(chunk(b"tEXt", b"Author\0Ana"));
        png.extend(chunk(b"zTXt", b"Comment\0\0zz"));
        png.extend(chunk(b"iTXt", b"XML:com.adobe.xmp\0\0\0\0\0<xmp/>"));
        png.extend(chunk(b"tIME", &[7, 234, 12, 11, 9, 0, 0]));
        png.extend(chunk(b"pHYs", &[0, 0, 11, 19, 0, 0, 11, 19, 1]));
        png.extend(chunk(b"prVt", b"private tracking"));
        png.extend(chunk(b"IDAT", b"compressed pixels"));
        png.extend(chunk(b"IEND", b""));
        png.extend_from_slice(b"trailing");
        png
    }

    #[test]
    fn a_png_loses_its_text_time_and_exif_chunks() {
        let clean = without_metadata(screenshot_png()).unwrap();
        for leak in [
            &b"eXIf"[..],
            b"tEXt",
            b"zTXt",
            b"iTXt",
            b"tIME",
            b"prVt",
            b"trailing",
        ] {
            assert!(
                !contains(&clean, leak),
                "{:?} left",
                String::from_utf8_lossy(leak)
            );
        }
        let mut expected = PNG_SIGNATURE.to_vec();
        expected.extend(chunk(b"IHDR", &[0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]));
        expected.extend(chunk(b"iCCP", b"sRGB profile"));
        expected.extend(chunk(b"pHYs", &[0, 0, 11, 19, 0, 0, 11, 19, 1]));
        expected.extend(chunk(b"IDAT", b"compressed pixels"));
        expected.extend(chunk(b"IEND", b""));
        assert_eq!(clean, expected);
    }

    #[test]
    fn a_damaged_png_is_refused() {
        let whole = screenshot_png();
        let without_end = whole[..whole.len() - 20].to_vec();
        assert_eq!(without_metadata(without_end), Err(Damaged));
        let mut lying_length = PNG_SIGNATURE.to_vec();
        lying_length.extend_from_slice(&[0xFF, 0xFF, 0xFF, 0xFF, b'I', b'H', b'D', b'R']);
        assert_eq!(without_metadata(lying_length), Err(Damaged));
    }

    #[test]
    fn other_files_are_left_alone() {
        let pdf = b"%PDF-1.7 GPS".to_vec();
        assert_eq!(without_metadata(pdf.clone()), Ok(pdf));
    }

    #[test]
    fn formats_are_told_apart_by_their_first_bytes() {
        let ftyp = |brand: &[u8]| [&[0, 0, 0, 24][..], b"ftyp", brand, b"\0\0\0\0"].concat();
        for (head, expected) in [
            (vec![0xFF, 0xD8, 0xFF, 0xE1], Format::Jpeg),
            (PNG_SIGNATURE.to_vec(), Format::Png),
            (ftyp(b"heic"), Format::Heif),
            (ftyp(b"mif1"), Format::Heif),
            (ftyp(b"msf1"), Format::Heif),
            (ftyp(b"avif"), Format::Heif),
            (b"RIFF\x10\0\0\0WEBPVP8 ".to_vec(), Format::WebP),
            (b"II*\0\x08\0\0\0".to_vec(), Format::Uncleaned),
            (b"MM\0*\0\0\0\x08".to_vec(), Format::Uncleaned),
            (ftyp(b"qt  "), Format::Uncleaned),
            (ftyp(b"isom"), Format::Uncleaned),
            (ftyp(b"M4V "), Format::Uncleaned),
            (b"\0\0\0\x08wide".to_vec(), Format::Uncleaned),
            (vec![0x1A, 0x45, 0xDF, 0xA3, 0x01], Format::Uncleaned),
            (b"RIFF\x10\0\0\0AVI LIST".to_vec(), Format::Uncleaned),
            (b"RIFF\x10\0\0\0WAVEfmt ".to_vec(), Format::Other),
            (b"%PDF-1.7".to_vec(), Format::Other),
            (b"II".to_vec(), Format::Other),
            (Vec::new(), Format::Other),
        ] {
            assert_eq!(format(&head), expected, "{head:?}");
            assert_eq!(keeps_metadata(&head), expected == Format::Uncleaned);
        }
    }

    fn bmff(kind: &[u8; 4], content: &[u8]) -> Vec<u8> {
        let mut out = u32::try_from(content.len() + 8)
            .unwrap()
            .to_be_bytes()
            .to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(content);
        out
    }

    fn full_box(kind: &[u8; 4], version: u8, content: &[u8]) -> Vec<u8> {
        bmff(kind, &[&[version, 0, 0, 0][..], content].concat())
    }

    fn infe(id: u16, kind: &[u8; 4], content_type: &[u8]) -> Vec<u8> {
        let body = [
            &id.to_be_bytes()[..],
            &[0, 0],
            kind,
            b"name\0",
            content_type,
        ]
        .concat();
        full_box(b"infe", 2, &body)
    }

    struct Extent {
        id: u16,
        method: u16,
        data_reference: u16,
        base: u64,
        offset: u64,
        length: u64,
    }

    fn put(body: &mut Vec<u8>, size: u8, value: u64) {
        match size {
            4 => body.extend_from_slice(&u32::try_from(value).unwrap().to_be_bytes()),
            _ => body.extend_from_slice(&value.to_be_bytes()),
        }
    }

    fn iloc(version: u8, size: u8, extents: &[Extent]) -> Vec<u8> {
        let index_size = if version == 0 { 0 } else { size };
        let mut body = vec![(size << 4) | size, (size << 4) | index_size];
        let count = u16::try_from(extents.len()).unwrap();
        match version {
            2 => body.extend_from_slice(&u32::from(count).to_be_bytes()),
            _ => body.extend_from_slice(&count.to_be_bytes()),
        }
        for extent in extents {
            match version {
                2 => body.extend_from_slice(&u32::from(extent.id).to_be_bytes()),
                _ => body.extend_from_slice(&extent.id.to_be_bytes()),
            }
            if version > 0 {
                body.extend_from_slice(&extent.method.to_be_bytes());
            }
            body.extend_from_slice(&extent.data_reference.to_be_bytes());
            put(&mut body, size, extent.base);
            body.extend_from_slice(&1u16.to_be_bytes());
            if index_size > 0 {
                put(&mut body, size, 0);
            }
            put(&mut body, size, extent.offset);
            put(&mut body, size, extent.length);
        }
        full_box(b"iloc", version, &body)
    }

    const PIXELS: &[u8] = b"compressed pixels";
    const EXIF_ITEM: &[u8] = b"\0\0\0\0MM\0*GPS 48.8584 N Acme";
    const XMP_ITEM: &[u8] = b"<x:xmpmeta>Paris</x:xmpmeta>";

    /// A HEIC with its image and Exif in `mdat` and its XMP in `idat` (in `mdat` with iloc v0,
    /// which has no construction method); `tweak` edits the item locations.
    fn heic(version: u8, size: u8, tweak: impl Fn(&mut Vec<Extent>)) -> Vec<u8> {
        let in_idat = version > 0;
        let idat = if in_idat {
            [XMP_ITEM, b"kept"].concat()
        } else {
            b"kept".to_vec()
        };
        let build = |mdat_at: u64| {
            let item = |id, offset: usize, length: usize| Extent {
                id,
                method: 0,
                data_reference: 0,
                base: mdat_at,
                offset: offset as u64,
                length: length as u64,
            };
            let xmp = if in_idat {
                Extent {
                    method: 1,
                    base: 0,
                    ..item(3, 0, XMP_ITEM.len())
                }
            } else {
                item(3, PIXELS.len() + EXIF_ITEM.len(), XMP_ITEM.len())
            };
            let mut extents = vec![
                item(1, 0, PIXELS.len()),
                item(2, PIXELS.len(), EXIF_ITEM.len()),
                xmp,
            ];
            tweak(&mut extents);
            let mut iinf = 3u16.to_be_bytes().to_vec();
            iinf.extend(infe(1, b"hvc1", b""));
            iinf.extend(infe(2, b"Exif", b""));
            iinf.extend(infe(3, b"mime", b"application/rdf+xml\0"));
            let mut meta = full_box(b"hdlr", 0, &[&[0; 4][..], b"pict", &[0; 13]].concat());
            meta.extend(full_box(b"iinf", 0, &iinf));
            meta.extend(iloc(version, size, &extents));
            meta.extend(bmff(b"iprp", &bmff(b"ipco", &bmff(b"irot", &[1]))));
            meta.extend(bmff(b"idat", &idat));
            let mut file = bmff(b"ftyp", b"heic\0\0\0\0mif1heic");
            file.extend(full_box(b"meta", 0, &meta));
            file
        };
        let mdat_at = build(0).len() as u64 + 8;
        let mut file = build(mdat_at);
        let mut mdat = [PIXELS, EXIF_ITEM].concat();
        if !in_idat {
            mdat.extend_from_slice(XMP_ITEM);
        }
        file.extend(bmff(b"mdat", &mdat));
        file
    }

    fn zeroed(mut bytes: Vec<u8>, parts: &[&[u8]]) -> Vec<u8> {
        for part in parts {
            let at = bytes.windows(part.len()).position(|w| w == *part).unwrap();
            bytes[at..at + part.len()].fill(0);
        }
        bytes
    }

    #[test]
    fn a_heic_loses_its_exif_and_xmp_items_in_place() {
        for (version, size) in [(0, 4), (1, 4), (2, 8)] {
            let original = heic(version, size, |_| {});
            let clean = without_metadata(original.clone()).unwrap();
            assert_eq!(
                clean,
                zeroed(original, &[EXIF_ITEM, XMP_ITEM]),
                "iloc v{version}"
            );
            for leak in [&b"GPS"[..], b"Acme", b"Paris"] {
                assert!(!contains(&clean, leak));
            }
            assert!(contains(&clean, PIXELS));
            assert!(contains(&clean, b"irot\x01"));
            assert!(contains(&clean, b"kept"));
        }
    }

    #[test]
    fn a_heic_without_metadata_items_is_unchanged() {
        let mut bare = heic(1, 4, |_| {});
        let at = bare.windows(4).position(|w| w == b"Exif").unwrap();
        bare[at..at + 4].copy_from_slice(b"thmb");
        let at = bare
            .windows(19)
            .position(|w| w == b"application/rdf+xml")
            .unwrap();
        bare[at] = b'x';
        assert_eq!(without_metadata(bare.clone()), Ok(bare));
    }

    #[test]
    fn a_heic_that_cannot_be_read_safely_is_refused() {
        let refused = |bytes: Vec<u8>| assert_eq!(without_metadata(bytes), Err(Damaged));
        assert!(without_metadata(heic(1, 4, |extents| extents[0].method = 2)).is_ok());
        refused(heic(1, 4, |extents| extents[1].method = 2));
        refused(heic(1, 4, |extents| extents[1].data_reference = 1));
        refused(heic(1, 4, |extents| extents[1].length = 0));
        refused(heic(1, 4, |extents| extents[1].offset += 1000));
        refused(heic(1, 4, |extents| extents[2].length += 10));
        refused(heic(2, 8, |extents| extents[1].offset = u64::MAX));
        refused(heic(2, 8, |extents| extents[1].length = u64::MAX - 10));

        let original = heic(1, 4, |_| {});
        let patched = |kind: &[u8], value: u8| {
            let mut bytes = original.clone();
            let at = bytes.windows(4).position(|w| w == kind).unwrap();
            bytes[at + 4] = value;
            bytes
        };
        refused(patched(b"iloc", 3));
        refused(patched(b"infe", 1));
        refused(original[..original.len() - 5].to_vec());
        refused([&original[..], &bmff(b"moov", b"track metadata")[..]].concat());
        let mut no_meta = original.clone();
        let at = no_meta.windows(4).position(|w| w == b"meta").unwrap();
        no_meta[at..at + 4].copy_from_slice(b"free");
        refused(no_meta);
    }

    fn riff_chunk(kind: &[u8; 4], data: &[u8]) -> Vec<u8> {
        let mut chunk = kind.to_vec();
        chunk.extend_from_slice(&u32::try_from(data.len()).unwrap().to_le_bytes());
        chunk.extend_from_slice(data);
        if data.len() % 2 == 1 {
            chunk.push(0);
        }
        chunk
    }

    fn webp(chunks: &[Vec<u8>]) -> Vec<u8> {
        let body = chunks.concat();
        let mut file = b"RIFF".to_vec();
        file.extend_from_slice(&u32::try_from(body.len() + 4).unwrap().to_le_bytes());
        file.extend_from_slice(b"WEBP");
        file.extend(body);
        file
    }

    fn vp8x(flags: u8) -> Vec<u8> {
        riff_chunk(b"VP8X", &[flags, 0, 0, 0, 0, 0, 0, 0, 0, 0])
    }

    #[test]
    fn a_webp_loses_its_exif_and_xmp_chunks() {
        let original = webp(&[
            vp8x(0x2C),
            riff_chunk(b"ICCP", b"profile"),
            riff_chunk(b"EXIF", b"MM\0*GPS"),
            riff_chunk(b"VP8 ", b"pixels!"),
            riff_chunk(b"XMP ", b"<x>Paris</x>"),
        ]);
        let mut with_trailer = original.clone();
        with_trailer.extend_from_slice(b"trailing GPS");
        let expected = webp(&[
            vp8x(0x20),
            riff_chunk(b"ICCP", b"profile"),
            riff_chunk(b"VP8 ", b"pixels!"),
        ]);
        assert_eq!(without_metadata(original), Ok(expected.clone()));
        assert_eq!(without_metadata(with_trailer), Ok(expected));
    }

    #[test]
    fn a_damaged_webp_is_refused() {
        let refused = |bytes: Vec<u8>| assert_eq!(without_metadata(bytes), Err(Damaged));
        let whole = webp(&[vp8x(0x08), riff_chunk(b"EXIF", b"GPS!")]);
        refused(whole[..whole.len() - 2].to_vec());
        let mut lying_chunk = whole.clone();
        lying_chunk[34] = 0xFF;
        refused(lying_chunk);
        refused(webp(&[riff_chunk(b"VP8X", &[0x08, 0, 0, 0])]));
        refused(webp(&[riff_chunk(b"VP8 ", b"odd")])[..19].to_vec());
        refused(b"RIFF\x02\0\0\0WEBP".to_vec());
    }

    #[tokio::test]
    async fn a_picture_on_disk_is_cleaned_and_left_untouched() {
        let dir = std::env::temp_dir().join(format!("orbit-attachments-{}", uuid::Uuid::now_v7()));
        std::fs::create_dir_all(&dir).unwrap();
        let photo = dir.join("summit.dat");
        let original = phone_jpeg(6);
        std::fs::write(&photo, &original).unwrap();
        let notes = dir.join("notes.txt");
        std::fs::write(&notes, b"GPS").unwrap();

        let clean = cleaned_picture(&photo).await.unwrap().unwrap();
        assert!(!contains(&clean, b"GPS"));
        assert_eq!(std::fs::read(&photo).unwrap(), original);
        assert_eq!(cleaned_picture(&notes).await.unwrap(), None);
        let damaged = dir.join("damaged.jpg");
        std::fs::write(&damaged, &original[..40]).unwrap();
        assert!(cleaned_picture(&damaged).await.is_err());

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
