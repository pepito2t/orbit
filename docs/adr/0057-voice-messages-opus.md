# 0057. Voice messages: recorded in the window, encoded to Ogg Opus in Rust

Status: accepted (#165)

## Context

WhatsApp and Telegram voice notes are Ogg files holding Opus audio (WhatsApp's `audio/ogg; codecs=opus` with `ptt`, Telegram's voice document). Orbit records them in the window, where the webviews differ: WKWebView's `MediaRecorder` makes AAC in MP4, WebView2's WebM, WebKitGTK depends on GStreamer. None makes Ogg Opus everywhere, and the libopus bindings (`opus`, `audiopus`) need a C build with CMake on every target.

## Decision

- The window records raw samples (Web Audio, `getUserMedia`), brings them to 16 kHz mono 16-bit, and hands them to Rust as base64.
- Rust encodes them with `opus-pure`: a pure-Rust Opus encoder with an Ogg writer, no C, no build script, no dependency (BSD-3-Clause). The file is gapless (the last packet says where the audio stops), at 24 kb/s for speech.
- The same step gives the length and a 64-bar waveform (0 to 100): WhatsApp takes it as is, Telegram packed in 5 bits a bar.
- Recordings stop and are sent at 10 minutes. On macOS, the microphone prompt shows `NSMicrophoneUsageDescription` from `Info.plist`, now naming voice messages, under the hardened runtime's existing `audio-input` entitlement. A refusal shows where to allow it in System Settings.

## Consequences

- One new dependency, `opus-pure`, young (2026) but checked against libopus by its authors; swapping it for libopus bindings would touch only `voice_note.rs`.
- The samples cross the IPC as base64: about 2.7 MB a minute, fine for voice notes.
- Received voice notes show their waveform and length from the message itself, before anything is downloaded.
