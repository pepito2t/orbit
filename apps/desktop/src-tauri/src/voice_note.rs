//! Voice messages recorded in the window: 16 kHz mono PCM in, an Ogg Opus file out (what
//! WhatsApp and Telegram voice notes are), with its length and a waveform to draw (ADR 0058).

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use opus_pure::{Application, OggOpusWriter, OpusEncoder, OpusHead, MAX_PACKET_BYTES};

use crate::error::CommandError;

/// What the window records at: Opus codes speech fully at 16 kHz.
pub const SAMPLE_RATE: u32 = 16_000;
/// Longer recordings are refused; the window stops at this length.
pub const MAX_SECONDS: u32 = 10 * 60;
/// 20 ms frames, the usual size for speech.
const FRAME: usize = SAMPLE_RATE as usize / 50;
const BITRATE: i32 = 24_000;
/// Bars of a waveform, as WhatsApp sends them; each from 0 to 100.
const WAVEFORM_BARS: usize = 64;

#[derive(Debug, thiserror::Error, PartialEq, Eq)]
pub enum VoiceNoteError {
    #[error("The recording is empty.")]
    Empty,
    #[error("Voice messages can last up to 10 minutes.")]
    TooLong,
    #[error("The recording couldn't be prepared.")]
    Encode,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct VoiceNote {
    /// An Ogg Opus file.
    pub ogg: Vec<u8>,
    pub seconds: u32,
    /// [`WAVEFORM_BARS`] levels from 0 to 100.
    pub waveform: Vec<u8>,
}

/// The window's recording (base64 of little-endian 16-bit samples at [`SAMPLE_RATE`]) as a
/// voice note, encoded off the async runtime.
pub async fn prepare(pcm: String) -> Result<VoiceNote, CommandError> {
    let bytes = STANDARD
        .decode(pcm)
        .map_err(|_| CommandError::invalid(VoiceNoteError::Empty.to_string()))?;
    tokio::task::spawn_blocking(move || encode(&samples(&bytes)))
        .await
        .map_err(|error| {
            tracing::error!(%error, "voice message encoding stopped");
            CommandError::invalid(VoiceNoteError::Encode.to_string())
        })?
        .map_err(|error| CommandError::invalid(error.to_string()))
}

/// Little-endian 16-bit samples, as the window sends them.
pub fn samples(bytes: &[u8]) -> Vec<i16> {
    bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| i16::from_le_bytes(*pair))
        .collect()
}

/// Encodes a recording at [`SAMPLE_RATE`], gapless: it decodes back to these samples exactly.
pub fn encode(pcm: &[i16]) -> Result<VoiceNote, VoiceNoteError> {
    if pcm.is_empty() {
        return Err(VoiceNoteError::Empty);
    }
    let seconds = u32::try_from(pcm.len().div_ceil(SAMPLE_RATE as usize))
        .map_err(|_| VoiceNoteError::TooLong)?;
    if seconds > MAX_SECONDS {
        return Err(VoiceNoteError::TooLong);
    }
    let ogg = ogg_opus(pcm).map_err(|error| {
        tracing::warn!(%error, "voice message not encoded");
        VoiceNoteError::Encode
    })?;
    Ok(VoiceNote {
        ogg,
        seconds,
        waveform: waveform(pcm),
    })
}

fn ogg_opus(pcm: &[i16]) -> opus_pure::Result<Vec<u8>> {
    let mut encoder = OpusEncoder::new(SAMPLE_RATE as i32, 1, Application::Voip)?;
    encoder.bitrate_bps = BITRATE;
    let head = OpusHead::for_encoder(&encoder, SAMPLE_RATE);
    // Opus runs `pre_skip` samples (at 48 kHz) behind its input: that much silence more flushes
    // the end, and the last packet's length tells the player where the audio stopped.
    let ticks = 48_000 / SAMPLE_RATE as usize;
    let frames = (pcm.len() + usize::from(head.pre_skip).div_ceil(ticks)).div_ceil(FRAME);
    let final_granule = u64::from(head.pre_skip) + (pcm.len() * ticks) as u64;
    let mut writer = OggOpusWriter::new(Vec::new(), head)?;
    let mut packet = vec![0u8; MAX_PACKET_BYTES];
    let mut block = vec![0i16; FRAME];
    for index in 0..frames {
        let start = (index * FRAME).min(pcm.len());
        let end = (start + FRAME).min(pcm.len());
        block[..end - start].copy_from_slice(&pcm[start..end]);
        block[end - start..].fill(0);
        let size = encoder.encode_s16(&block, FRAME, &mut packet)?;
        if index + 1 == frames {
            let left = final_granule.saturating_sub(u64::try_from(writer.granule()).unwrap_or(0));
            writer.write_packet_with_duration(&packet[..size], u32::try_from(left).unwrap_or(0))?;
        } else {
            writer.write_packet(&packet[..size])?;
        }
    }
    writer.finish()
}

/// The loudest sample of each slice of the recording, scaled so the loudest bar is 100.
fn waveform(pcm: &[i16]) -> Vec<u8> {
    let slice = pcm.len().div_ceil(WAVEFORM_BARS).max(1);
    let peaks: Vec<u32> = pcm
        .chunks(slice)
        .map(|chunk| {
            chunk
                .iter()
                .map(|sample| u32::from(sample.unsigned_abs()))
                .max()
                .unwrap_or(0)
        })
        .collect();
    let loudest = peaks.iter().copied().max().unwrap_or(0).max(1);
    peaks
        .into_iter()
        .map(|peak| u8::try_from(peak * 100 / loudest).unwrap_or(100))
        .collect()
}

#[cfg(test)]
mod tests {
    use opus_pure::OggOpusReader;

    use super::*;

    fn tone(seconds: f32) -> Vec<i16> {
        let count = (SAMPLE_RATE as f32 * seconds) as usize;
        (0..count)
            .map(|index| {
                let rising = index as f32 / count as f32;
                let wave =
                    (index as f32 * 440.0 * std::f32::consts::TAU / SAMPLE_RATE as f32).sin();
                (wave * rising * 20_000.0) as i16
            })
            .collect()
    }

    #[test]
    fn a_recording_becomes_an_ogg_opus_file_with_its_length_and_waveform() {
        let note = encode(&tone(2.5)).unwrap();
        assert!(note.ogg.starts_with(b"OggS"));
        assert_eq!(note.seconds, 3);
        assert_eq!(note.waveform.len(), WAVEFORM_BARS);
        assert_eq!(note.waveform.iter().max(), Some(&100));
        assert!(note.waveform[0] < note.waveform[WAVEFORM_BARS - 1]);

        let mut reader = OggOpusReader::new(std::io::Cursor::new(note.ogg)).unwrap();
        assert_eq!(reader.head().channel_count, 1);
        let mut packets = 0;
        while reader.read_packet().unwrap().is_some() {
            packets += 1;
        }
        assert!(packets >= 125, "{packets} packets of 20 ms for 2.5 s");
    }

    #[test]
    fn an_empty_or_overlong_recording_is_refused() {
        assert_eq!(encode(&[]), Err(VoiceNoteError::Empty));
        let long = vec![0i16; (SAMPLE_RATE * (MAX_SECONDS + 1)) as usize];
        assert_eq!(encode(&long), Err(VoiceNoteError::TooLong));
    }

    #[test]
    fn little_endian_bytes_become_samples() {
        assert_eq!(samples(&[0x01, 0x00, 0xff, 0xff, 0x7f]), [1, -1]);
    }
}
