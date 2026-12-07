//! Server-Sent Events, read incrementally. Network chunks split events anywhere, even inside
//! a UTF-8 character: bytes are buffered until a whole event (blank line) is there.

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Event {
    pub name: Option<String>,
    pub data: String,
}

#[derive(Default)]
pub struct SseReader {
    buffer: Vec<u8>,
}

impl SseReader {
    /// Feeds bytes; returns the events completed by them.
    pub fn push(&mut self, chunk: &[u8]) -> Vec<Event> {
        self.buffer.extend_from_slice(chunk);
        let mut events = Vec::new();
        while let Some(end) = find_blank_line(&self.buffer) {
            let raw: Vec<u8> = self.buffer.drain(..end.0).collect();
            self.buffer.drain(..end.1 - end.0);
            let text = String::from_utf8_lossy(&raw);
            let mut name = None;
            let mut data = Vec::new();
            for line in text.lines() {
                if let Some(value) = line.strip_prefix("event:") {
                    name = Some(value.trim().to_owned());
                } else if let Some(value) = line.strip_prefix("data:") {
                    data.push(value.strip_prefix(' ').unwrap_or(value).to_owned());
                }
            }
            if !data.is_empty() {
                events.push(Event {
                    name,
                    data: data.join("\n"),
                });
            }
        }
        events
    }
}

/// Position of the first event separator: (where the event ends, where the next starts).
fn find_blank_line(buffer: &[u8]) -> Option<(usize, usize)> {
    let lf = buffer
        .windows(2)
        .position(|w| w == b"\n\n")
        .map(|at| (at, at + 2));
    let crlf = buffer
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .map(|at| (at, at + 4));
    match (lf, crlf) {
        (Some(a), Some(b)) => Some(if a.0 <= b.0 { a } else { b }),
        (a, b) => a.or(b),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn events_split_anywhere_come_out_whole() {
        let stream =
            "event: content_block_delta\ndata: {\"text\":\"é\"}\n\ndata: [DONE]\n\n".as_bytes();
        // Split inside "é" (two bytes) and inside the separator.
        let cut = stream.iter().position(|b| *b == 0xC3).unwrap() + 1;
        let mut reader = SseReader::default();
        let mut events = reader.push(&stream[..cut]);
        assert!(events.is_empty());
        events.extend(reader.push(&stream[cut..cut + 5]));
        events.extend(reader.push(&stream[cut + 5..]));
        assert_eq!(events.len(), 2);
        assert_eq!(events[0].name.as_deref(), Some("content_block_delta"));
        assert_eq!(events[0].data, "{\"text\":\"é\"}");
        assert_eq!(events[1].data, "[DONE]");
    }
}
