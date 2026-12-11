//! Removes what a picture says about where, when and with what it was taken before it is sent:
//! a lossless rewrite of JPEG and PNG files that keeps their compressed pixels byte for byte.
//! JPEG keeps only its structure, the JFIF header (without thumbnail), the ICC colour profile,
//! the Adobe colour marker and, rebuilt alone, the Exif orientation; PNG keeps its critical
//! chunks and an allowlist of colour and animation chunks. Data after the image's end goes too.

use std::path::Path;

use tokio::io::AsyncReadExt;

use crate::error::CommandError;

/// The largest picture read into memory to be cleaned.
pub const MAX_PICTURE_BYTES: u64 = 100 * 1024 * 1024;

const JPEG_START: [u8; 3] = [0xFF, 0xD8, 0xFF];
const PNG_SIGNATURE: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A];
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

/// `bytes` without metadata when they are a JPEG or PNG picture, else unchanged.
pub fn without_metadata(bytes: Vec<u8>) -> Result<Vec<u8>, Damaged> {
    if bytes.starts_with(&JPEG_START) {
        clean_jpeg(&bytes)
    } else if bytes.starts_with(&PNG_SIGNATURE) {
        clean_png(&bytes)
    } else {
        Ok(bytes)
    }
}

/// Like [`without_metadata`], with the error the UI shows.
pub fn cleaned(bytes: Vec<u8>) -> Result<Vec<u8>, CommandError> {
    without_metadata(bytes).map_err(|damaged| CommandError::invalid(damaged.to_string()))
}

/// The picture at `path` without metadata, or `None` when the file is not a JPEG or PNG (then
/// it is sent from disk as is).
pub async fn cleaned_picture(path: &Path) -> Result<Option<Vec<u8>>, CommandError> {
    let file = tokio::fs::File::open(path).await?;
    let size = file.metadata().await?.len();
    let mut head = Vec::with_capacity(PNG_SIGNATURE.len());
    file.take(PNG_SIGNATURE.len() as u64)
        .read_to_end(&mut head)
        .await?;
    if !head.starts_with(&JPEG_START) && !head.starts_with(&PNG_SIGNATURE) {
        return Ok(None);
    }
    if size > MAX_PICTURE_BYTES {
        return Err(CommandError::invalid("Pictures over 100 MB can't be sent."));
    }
    cleaned(tokio::fs::read(path).await?).map(Some)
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
