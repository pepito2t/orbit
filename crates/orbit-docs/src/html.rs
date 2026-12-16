//! Apple Notes HTML as the Markdown the Orbit editor writes (ADR 0063, ADR 0086). The HTML is
//! untrusted: its text is escaped, only known tags mean something, and no tag is copied.

use dom_query::{Document, NodeRef};

/// Deeper than this, only the text is kept: hostile nesting must not exhaust the stack.
const MAX_DEPTH: usize = 128;
/// Older Notes write titles and headings as bold text in these sizes rather than `<h1>`, `<h2>`.
const TITLE_PX: f32 = 24.0;
const HEADING_PX: f32 = 18.0;
const LINK_SCHEMES: [&str; 4] = ["http://", "https://", "mailto:", "tel:"];

#[derive(Debug, Default, PartialEq, Eq)]
pub struct HtmlNote {
    pub markdown: String,
    /// Pictures `store_picture` took.
    pub pictures: usize,
    /// Pictures it refused: they are not in the Markdown.
    pub lost_pictures: usize,
}

/// Converts a note's HTML. `store_picture` gets each picture's `src` and returns what to link
/// to. A first line that only repeats `title` is left out.
pub fn html_to_markdown(
    html: &str,
    title: Option<&str>,
    store_picture: &mut dyn FnMut(&str) -> Option<String>,
) -> HtmlNote {
    let document = Document::from(html);
    let mut walker = Walker {
        title,
        store_picture,
        blocks: Vec::new(),
        pieces: Vec::new(),
        lists: Vec::new(),
        mode: Mode::Block,
        pictures: 0,
        lost_pictures: 0,
    };
    walker.walk(&document.root(), &Marks::default(), 0);
    walker.flush();
    HtmlNote {
        markdown: join_blocks(&walker.blocks),
        pictures: walker.pictures,
        lost_pictures: walker.lost_pictures,
    }
}

/// A Markdown link, `None` when `url` is of a kind Orbit does not open.
pub fn markdown_link(text: &str, url: &str) -> Option<String> {
    Some(format!("[{}]({})", escape(text.trim()), safe_link(url)?))
}

#[derive(Debug, Clone, Default, PartialEq)]
struct Marks {
    link: Option<String>,
    bold: bool,
    italic: bool,
    strike: bool,
    underline: bool,
    code: bool,
    /// Heading level its font size stands for; 0: body text.
    heading: u8,
}

#[derive(Debug, Clone, PartialEq)]
enum Content {
    /// `\n` is a line break of the note.
    Text(String),
    Picture(String),
}

#[derive(Debug, Clone, PartialEq)]
struct Piece {
    marks: Marks,
    content: Content,
}

impl Piece {
    fn is_blank(&self) -> bool {
        matches!(&self.content, Content::Text(text) if text.trim().is_empty())
    }
}

#[derive(Debug, PartialEq)]
enum Block {
    Blank,
    Text(String),
    Heading(String),
    Item {
        text: String,
        /// First of a list that is not inside another.
        first: bool,
    },
    Code(String),
    Table(String),
    Rule,
}

struct List {
    ordered: bool,
    next: usize,
    /// Width of its last marker, which its nested lists are indented by; none before an item.
    marker: Option<usize>,
}

#[derive(Clone, Copy, PartialEq)]
enum Mode {
    Block,
    Item,
    Cell,
}

struct Walker<'a> {
    title: Option<&'a str>,
    store_picture: &'a mut dyn FnMut(&str) -> Option<String>,
    blocks: Vec<Block>,
    /// Inline content of the block being read.
    pieces: Vec<Piece>,
    lists: Vec<List>,
    mode: Mode,
    pictures: usize,
    lost_pictures: usize,
}

impl Walker<'_> {
    fn walk(&mut self, node: &NodeRef, marks: &Marks, depth: usize) {
        if node.is_text() {
            return self.text(&node.text(), marks);
        }
        if depth > MAX_DEPTH {
            return self.text(&node.text(), marks);
        }
        let name = node.node_name().unwrap_or_default();
        match &*name {
            "script" | "style" | "head" | "title" | "template" | "iframe" | "noscript" => {}
            "br" => self.push(marks, "\n"),
            "hr" => {
                self.flush();
                self.blocks.push(Block::Rule);
            }
            "img" => self.picture(node, marks),
            "h1" | "h2" | "h3" | "h4" | "h5" | "h6" if self.mode == Mode::Block => {
                self.flush();
                self.children(node, marks, depth);
                let level = name.as_bytes()[1] - b'0';
                for piece in &mut self.pieces {
                    piece.marks.heading = level;
                }
                self.flush();
            }
            "ul" | "ol" if self.mode != Mode::Cell => {
                self.flush();
                self.lists.push(List {
                    ordered: &*name == "ol",
                    next: node
                        .attr("start")
                        .and_then(|start| start.parse().ok())
                        .unwrap_or(1),
                    marker: None,
                });
                self.children(node, marks, depth);
                self.flush();
                self.lists.pop();
            }
            "li" if self.mode != Mode::Cell => {
                self.flush();
                let outer = std::mem::replace(&mut self.mode, Mode::Item);
                self.children(node, marks, depth);
                self.flush();
                self.mode = outer;
            }
            "table" if self.mode != Mode::Cell => self.table(node, marks, depth),
            "pre" if self.mode == Mode::Block => {
                self.flush();
                for line in node.text().trim_end().lines() {
                    self.blocks.push(Block::Code(line.to_owned()));
                }
            }
            "div" | "p" | "blockquote" | "section" | "article" | "tr" | "td" | "th" | "ul"
            | "ol" | "li" | "table" | "pre" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => {
                self.boundary();
                self.children(node, marks, depth);
                self.boundary();
            }
            _ => self.children(node, &inline_marks(node, &name, marks), depth),
        }
    }

    fn children(&mut self, node: &NodeRef, marks: &Marks, depth: usize) {
        for child in node.children() {
            self.walk(&child, marks, depth + 1);
        }
    }

    fn text(&mut self, text: &str, marks: &Marks) {
        let mut out = String::with_capacity(text.len());
        let mut after_space = match self.pieces.last().map(|piece| &piece.content) {
            None => true,
            Some(Content::Text(before)) => before.ends_with([' ', '\n']),
            Some(Content::Picture(_)) => false,
        };
        for c in text.chars() {
            if c.is_ascii_whitespace() && !(marks.code && c == ' ') {
                if !after_space {
                    out.push(' ');
                }
                after_space = true;
            } else if c == '\u{a0}' {
                out.push(' ');
                after_space = false;
            } else if !c.is_control() {
                out.push(c);
                after_space = false;
            }
        }
        self.push(marks, &out);
    }

    fn push(&mut self, marks: &Marks, text: &str) {
        if text.is_empty() {
            return;
        }
        if let Some(Piece {
            marks: last,
            content: Content::Text(before),
        }) = self.pieces.last_mut()
        {
            if last == marks {
                before.push_str(text);
                return;
            }
        }
        self.pieces.push(Piece {
            marks: marks.clone(),
            content: Content::Text(text.to_owned()),
        });
    }

    fn picture(&mut self, node: &NodeRef, marks: &Marks) {
        let src = node.attr("src").unwrap_or_default();
        match (self.store_picture)(&src) {
            Some(link) => {
                self.pictures += 1;
                self.pieces.push(Piece {
                    marks: marks.clone(),
                    content: Content::Picture(link),
                });
            }
            None => self.lost_pictures += 1,
        }
    }

    fn table(&mut self, table: &NodeRef, marks: &Marks, depth: usize) {
        self.flush();
        let outer = std::mem::replace(&mut self.mode, Mode::Cell);
        let mut rows: Vec<Vec<String>> = Vec::new();
        for part in table.children() {
            let in_part = if part.has_name("tr") {
                vec![part]
            } else {
                part.children()
            };
            for row in in_part.iter().filter(|row| row.has_name("tr")) {
                let mut cells = Vec::new();
                for cell in row.children() {
                    if !(cell.has_name("td") || cell.has_name("th")) {
                        continue;
                    }
                    self.children(&cell, marks, depth + 3);
                    let pieces = std::mem::take(&mut self.pieces);
                    cells.push(
                        lines_of(&pieces)
                            .iter()
                            .map(|line| inline(line, 0).trim().replace('|', "\\|"))
                            .filter(|line| !line.is_empty())
                            .collect::<Vec<_>>()
                            .join("<br>"),
                    );
                }
                rows.push(cells);
            }
        }
        self.mode = outer;
        let columns = rows.iter().map(Vec::len).max().unwrap_or(0);
        if columns == 0 {
            return;
        }
        let mut lines = Vec::with_capacity(rows.len() + 1);
        for (at, mut cells) in rows.into_iter().enumerate() {
            cells.resize(columns, String::new());
            lines.push(format!("| {} |", cells.join(" | ")));
            // Markdown tables start with a header row: the note's first row becomes it.
            if at == 0 {
                lines.push(format!("|{}", " --- |".repeat(columns)));
            }
        }
        self.blocks.push(Block::Table(lines.join("\n")));
    }

    /// Between two blocks: a new block, or a new line of the same list item or cell.
    fn boundary(&mut self) {
        if self.mode == Mode::Block {
            return self.flush();
        }
        let breaks = matches!(
            self.pieces.last(),
            Some(Piece { content, .. }) if !matches!(content, Content::Text(text) if text.ends_with('\n'))
        );
        if breaks {
            self.push(&Marks::default(), "\n");
        }
    }

    fn flush(&mut self) {
        if self.mode == Mode::Cell {
            return self.boundary();
        }
        let pieces = std::mem::take(&mut self.pieces);
        if pieces.is_empty() {
            return;
        }
        let lines = lines_of(&pieces);
        if self.mode == Mode::Item {
            self.item(&lines);
        } else {
            for line in &lines {
                self.line(line);
            }
        }
    }

    fn line(&mut self, pieces: &[Piece]) {
        let shown: Vec<&Piece> = pieces.iter().filter(|piece| !piece.is_blank()).collect();
        let Some(first) = shown.first() else {
            self.blocks.push(Block::Blank);
            return;
        };
        if self.blocks.is_empty() && self.title.is_some_and(|title| repeats(pieces, title)) {
            self.title = None;
            return;
        }
        let level = first.marks.heading;
        if level > 0 && shown.iter().all(|piece| piece.marks.heading == level) {
            let all_bold = shown.iter().all(|piece| piece.marks.bold);
            let mut pieces = pieces.to_vec();
            if all_bold {
                pieces.iter_mut().for_each(|piece| piece.marks.bold = false);
            }
            let marker = "#".repeat(level.into());
            let text = inline(&pieces, 0);
            self.blocks
                .push(Block::Heading(format!("{marker} {}", text.trim())));
            return;
        }
        let is_code =
            |piece: &&Piece| piece.marks.code && matches!(piece.content, Content::Text(_));
        self.blocks.push(if shown.iter().all(is_code) {
            Block::Code(plain(pieces).trim_end().to_owned())
        } else {
            Block::Text(line_text(pieces))
        });
    }

    fn item(&mut self, lines: &[Vec<Piece>]) {
        let lines: Vec<String> = lines
            .iter()
            .map(|line| line_text(line))
            .filter(|line| !line.is_empty())
            .collect();
        if lines.is_empty() {
            return;
        }
        let indent: usize = self
            .lists
            .iter()
            .rev()
            .skip(1)
            .filter_map(|list| list.marker)
            .sum();
        let first = self.lists.iter().all(|list| list.marker.is_none());
        let marker = match self.lists.last_mut() {
            Some(list) => {
                let marker = if list.ordered {
                    format!("{}. ", list.next)
                } else {
                    "- ".to_owned()
                };
                list.next = list.next.saturating_add(1);
                list.marker = Some(marker.len());
                marker
            }
            None => "- ".to_owned(),
        };
        let next_line = format!("  \n{}", " ".repeat(indent + marker.len()));
        self.blocks.push(Block::Item {
            text: format!("{}{marker}{}", " ".repeat(indent), lines.join(&next_line)),
            first,
        });
    }
}

fn inline_marks(node: &NodeRef, name: &str, outer: &Marks) -> Marks {
    let mut marks = outer.clone();
    match name {
        "b" | "strong" => marks.bold = true,
        "i" | "em" => marks.italic = true,
        "u" | "ins" => marks.underline = true,
        "s" | "strike" | "del" => marks.strike = true,
        "tt" | "code" => marks.code = true,
        "a" => marks.link = node.attr("href").and_then(|href| safe_link(&href)),
        "span" => {
            if let Some(size) = node.attr("style").and_then(|style| font_px(&style)) {
                marks.heading = match size {
                    size if size >= TITLE_PX => 1,
                    size if size >= HEADING_PX => 2,
                    _ => 0,
                };
            }
        }
        _ => {}
    }
    marks
}

fn font_px(style: &str) -> Option<f32> {
    style.split(';').find_map(|rule| {
        let (name, value) = rule.split_once(':')?;
        (name.trim().eq_ignore_ascii_case("font-size"))
            .then(|| value.trim().strip_suffix("px")?.trim().parse().ok())?
    })
}

/// The pieces of each line; the break that ends the last one opens no new line.
fn lines_of(pieces: &[Piece]) -> Vec<Vec<Piece>> {
    let mut lines: Vec<Vec<Piece>> = vec![Vec::new()];
    for piece in pieces {
        let Content::Text(text) = &piece.content else {
            if let Some(line) = lines.last_mut() {
                line.push(piece.clone());
            }
            continue;
        };
        for (at, part) in text.split('\n').enumerate() {
            if at > 0 {
                lines.push(Vec::new());
            }
            if let (false, Some(line)) = (part.is_empty(), lines.last_mut()) {
                line.push(Piece {
                    marks: piece.marks.clone(),
                    content: Content::Text(part.to_owned()),
                });
            }
        }
    }
    if lines.len() > 1 && lines.last().is_some_and(Vec::is_empty) {
        lines.pop();
    }
    lines
}

fn plain(pieces: &[Piece]) -> String {
    pieces
        .iter()
        .map(|piece| match &piece.content {
            Content::Text(text) => text.as_str(),
            Content::Picture(_) => "",
        })
        .collect()
}

/// Whether a line says the title and nothing more (no link, no picture).
fn repeats(pieces: &[Piece], title: &str) -> bool {
    plain(pieces).trim() == title
        && pieces
            .iter()
            .all(|piece| piece.marks.link.is_none() && matches!(piece.content, Content::Text(_)))
}

fn line_text(pieces: &[Piece]) -> String {
    let line = inline(pieces, 0);
    let line = line.trim();
    if opens_block(line) {
        match line.find(['.', ')']) {
            Some(at) if line.starts_with(|c: char| c.is_ascii_digit()) => {
                format!("{}\\{}", &line[..at], &line[at..])
            }
            _ => format!("\\{line}"),
        }
    } else {
        line.to_owned()
    }
}

/// Whether Markdown would read this line of text as a heading, list item, rule or underline.
fn opens_block(line: &str) -> bool {
    let word = line.split(' ').next().unwrap_or_default();
    let digits = word.trim_end_matches(['.', ')']);
    matches!(word, "-" | "+")
        || (word.starts_with("--") && word.bytes().all(|b| b == b'-'))
        || (word.len() <= 6 && !word.is_empty() && word.bytes().all(|b| b == b'#'))
        || line == "="
        || (digits.len() + 1 == word.len()
            && !digits.is_empty()
            && digits.bytes().all(|b| b.is_ascii_digit()))
}

/// Writes the marks of `pieces` outermost first, in the order the editor nests them.
fn inline(pieces: &[Piece], level: u8) -> String {
    let same = |a: &Piece, b: &Piece| match level {
        0 => a.marks.link == b.marks.link,
        1 => a.marks.bold == b.marks.bold,
        2 => a.marks.italic == b.marks.italic,
        3 => a.marks.strike == b.marks.strike,
        _ => a.marks.underline == b.marks.underline,
    };
    let mut out = String::new();
    for group in pieces.chunk_by(same) {
        let marks = &group[0].marks;
        let inner = if level < 4 {
            inline(group, level + 1)
        } else {
            group.iter().map(piece_text).collect()
        };
        let link_end;
        let (open, close) = match level {
            0 => match &marks.link {
                Some(url) => {
                    link_end = format!("]({url})");
                    ("[", link_end.as_str())
                }
                None => ("", ""),
            },
            1 if marks.bold => ("**", "**"),
            2 if marks.italic => ("*", "*"),
            3 if marks.strike => ("~~", "~~"),
            4 if marks.underline => ("<u>", "</u>"),
            _ => ("", ""),
        };
        // `** bold **` is not bold: the spaces go outside the marks.
        let text = inner.trim();
        if text.is_empty() || open.is_empty() {
            out.push_str(&inner);
            continue;
        }
        let start = inner.len() - inner.trim_start().len();
        out.push_str(&inner[..start]);
        out.push_str(open);
        out.push_str(text);
        out.push_str(close);
        out.push_str(&inner[start + text.len()..]);
    }
    out
}

fn piece_text(piece: &Piece) -> String {
    match &piece.content {
        Content::Picture(link) => format!("![image]({link})"),
        Content::Text(text) if piece.marks.code && !text.trim().is_empty() => {
            let fence = "`".repeat(longest_backticks(text) + 1);
            let pad = if text.contains('`') { " " } else { "" };
            format!("{fence}{pad}{text}{pad}{fence}")
        }
        Content::Text(text) if piece.marks.link.is_some() => escape(text),
        Content::Text(text) => text.split_inclusive(' ').map(autolinked).collect(),
    }
}

fn longest_backticks(text: &str) -> usize {
    text.split(|c| c != '`').map(str::len).max().unwrap_or(0)
}

/// Text as the editor escapes it, so that none of it is read as Markdown or HTML.
fn escape(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let mut before = ' ';
    while let Some(c) = chars.next() {
        match c {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '\\' | '*' | '_' | '`' | '[' | ']' | '~' => out.extend(['\\', c]),
            // `==highlight==` and `$maths$`; `$5` stays text (ADR 0063).
            '=' if before == '=' => out.extend(['\\', c]),
            '$' if chars
                .peek()
                .is_some_and(|next| !next.is_whitespace() && !next.is_ascii_digit()) =>
            {
                out.extend(['\\', c]);
            }
            _ => out.push(c),
        }
        before = c;
    }
    out
}

/// A word, its web or mail address written as a link: left bare, the editor would add one and
/// the text would no longer be the file's.
fn autolinked(word: &str) -> String {
    let lower = word.to_ascii_lowercase();
    let web = ["https://", "http://", "www."]
        .iter()
        .filter_map(|start| lower.find(start))
        .min();
    let start = match web {
        Some(at) => at,
        None if word.contains('@') => word
            .find(|c: char| c.is_ascii_alphanumeric())
            .unwrap_or_default(),
        None => return escape(word),
    };
    let address = word[start..].trim_end_matches(|c: char| {
        c.is_whitespace() || ".,;:!?'\"*_~)]}>\u{bb}\u{201d}\u{2019}".contains(c)
    });
    let url = if web.is_none() {
        is_mail_address(address).then(|| format!("mailto:{address}"))
    } else if lower[start..].starts_with("www.") {
        address[4..]
            .contains('.')
            .then(|| format!("http://{address}"))
    } else {
        Some(address.to_owned())
    };
    match url.and_then(|url| markdown_link(address, &url)) {
        Some(link) => format!(
            "{}{link}{}",
            escape(&word[..start]),
            escape(&word[start + address.len()..])
        ),
        None => escape(word),
    }
}

fn is_mail_address(text: &str) -> bool {
    text.split_once('@').is_some_and(|(user, host)| {
        !user.is_empty()
            && user
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "._+-".contains(c))
            && host.contains('.')
            && host
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || ".-".contains(c))
    })
}

fn safe_link(url: &str) -> Option<String> {
    let url = url.trim();
    let lower = url.to_ascii_lowercase();
    LINK_SCHEMES
        .iter()
        .any(|scheme| lower.starts_with(scheme) && lower.len() > scheme.len())
        .then(|| {
            url.chars()
                .map(|c| {
                    if c.is_whitespace() || c.is_control() || "()<>\\|\"`".contains(c) {
                        let mut bytes = [0; 4];
                        c.encode_utf8(&mut bytes)
                            .bytes()
                            .map(|byte| format!("%{byte:02X}"))
                            .collect()
                    } else {
                        c.to_string()
                    }
                })
                .collect()
        })
}

fn join_blocks(blocks: &[Block]) -> String {
    let mut out = String::new();
    let mut before = &Block::Blank;
    let mut at = 0;
    while let Some(block) = blocks.get(at) {
        at += 1;
        let text = match block {
            Block::Blank => {
                before = block;
                continue;
            }
            Block::Code(first) => {
                let mut lines = vec![first.as_str()];
                // Blank lines between two lines of code belong to the code.
                while let Some(next) = blocks[at..].iter().position(|b| *b != Block::Blank) {
                    let Block::Code(line) = &blocks[at + next] else {
                        break;
                    };
                    lines.resize(lines.len() + next, "");
                    lines.push(line);
                    at += next + 1;
                }
                let code = lines.join("\n");
                let fence = "`".repeat((longest_backticks(&code) + 1).max(3));
                format!("{fence}\n{code}\n{fence}")
            }
            Block::Rule => "---".to_owned(),
            Block::Text(text)
            | Block::Heading(text)
            | Block::Item { text, .. }
            | Block::Table(text) => text.clone(),
        };
        if !out.is_empty() {
            out.push_str(match (before, block) {
                (Block::Text(_), Block::Text(_)) => "  \n",
                (Block::Item { .. }, Block::Item { first: false, .. }) => "\n",
                _ => "\n\n",
            });
        }
        out.push_str(&text);
        before = block;
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn convert(html: &str) -> String {
        html_to_markdown(html, None, &mut |_| None).markdown
    }

    #[test]
    fn a_note_as_apple_notes_writes_it() {
        let html = "<div><h1>Trip to Rome</h1></div>\n<div><br></div>\n\
            <div>Leave on <b>Friday</b>, <i>not</i> <u>Saturday</u> <strike>Sunday</strike>.</div>\n\
            <div>Second line</div>\n<div><br></div>\n\
            <div><h2>To pack</h2></div>\n\
            <ul>\n<li>Shoes</li>\n<ul>\n<li>Black</li>\n<li>Brown</li>\n</ul>\n<li>Hat</li>\n</ul>\n\
            <ol>\n<li>Book</li>\n<li>Pay<ul><li>card</li></ul></li>\n</ol>\n\
            <div>See <a href=\"https://example.com/a_(b)\">the map</a></div>\n";
        assert_eq!(
            html_to_markdown(html, Some("Trip to Rome"), &mut |_| None).markdown,
            "Leave on **Friday**, *not* <u>Saturday</u> ~~Sunday~~.  \nSecond line\n\n\
             ## To pack\n\n- Shoes\n  - Black\n  - Brown\n- Hat\n\n1. Book\n2. Pay\n   - card\n\n\
             See [the map](https://example.com/a_%28b%29)"
        );
    }

    #[test]
    fn the_first_line_stays_when_it_says_more_than_the_title() {
        let mut none = |_: &str| None;
        let html = "<div><h1><a href=\"https://e.com\">Plan</a></h1></div><div>x</div>";
        assert_eq!(
            html_to_markdown(html, Some("Plan"), &mut none).markdown,
            "# [Plan](https://e.com)\n\nx"
        );
        let html = "<div>Plan</div><div>Plan</div>";
        assert_eq!(
            html_to_markdown(html, Some("Plan"), &mut none).markdown,
            "Plan"
        );
    }

    #[test]
    fn older_notes_mark_headings_by_their_size() {
        assert_eq!(
            convert(
                "<div><b><span style=\"font-size: 24px\">Title</span></b><br></div>\
                 <div><b><span style=\"font-size: 18px\">Part</span></b></div>\
                 <div><span style=\"font-size: 24px\">Big</span> and small</div>"
            ),
            "# Title\n\n## Part\n\nBig and small"
        );
    }

    #[test]
    fn tables_and_code() {
        assert_eq!(
            convert(
                "<div><object><table><tbody><tr><td><div>a|b</div></td><td><div><b>B</b></div></td></tr>\
                 <tr><td><div>1</div><div>2</div></td></tr></tbody></table></object><br></div>"
            ),
            "| a\\|b | **B** |\n| --- | --- |\n| 1<br>2 |  |"
        );
        assert_eq!(
            convert(
                "<div><tt>if a &lt; b {</tt></div><div><tt><br></tt></div>\
                 <div><tt>&nbsp; ```x</tt></div><div>use <tt>a_b</tt></div>"
            ),
            "````\nif a < b {\n\n  ```x\n````\n\nuse `a_b`"
        );
    }

    #[test]
    fn text_is_never_read_as_markup() {
        assert_eq!(
            convert("<div>&lt;script&gt;x&lt;/script&gt; *a* [b](c) ==d== $e$ $5</div>"),
            "&lt;script&gt;x&lt;/script&gt; \\*a\\* \\[b\\](c) =\\=d=\\= \\$e$ $5"
        );
        assert_eq!(
            convert("<div># a</div><div>- b</div><div>1. c</div><div>---</div><div>#tag</div>"),
            "\\# a  \n\\- b  \n1\\. c  \n\\---  \n#tag"
        );
        let hostile = "<script>alert(1)</script><style>a{}</style><iframe src=x>f</iframe>\
            <div onclick=\"x()\">ok <a href=\"javascript:alert(1)\">link</a><svg onload=x></svg></div>";
        assert_eq!(convert(hostile), "ok link");
        let deep = format!(
            "{}deep &lt;b&gt;{}",
            "<div><b>".repeat(5000),
            "</b></div>".repeat(5000)
        );
        assert_eq!(convert(&deep), "**deep &lt;b&gt;**");
    }

    #[test]
    fn bare_addresses_become_links() {
        assert_eq!(
            convert("<div>(https://e.com/a_b), www.e.com. me@e.com a@b</div>"),
            "([https://e.com/a\\_b](https://e.com/a_b)), [www.e.com](http://www.e.com). \
             [me@e.com](mailto:me@e.com) a@b"
        );
    }

    #[test]
    fn marks_nest_and_leave_spaces_outside() {
        assert_eq!(
            convert("<div><b>one <i>two</i></b><u><b> three </b></u>four</div>"),
            "**one *two* <u>three</u>** four"
        );
        assert_eq!(convert("<ul><ul><li>a<br>b</li></ul></ul>"), "- a  \n  b");
    }

    #[test]
    fn pictures_are_stored_or_counted() {
        let mut seen = Vec::new();
        let note = html_to_markdown(
            "<div>a<img src=\"data:image/png;base64,AA==\"><br></div><div><img src=\"cid:1\"></div>",
            None,
            &mut |src| {
                seen.push(src.to_owned());
                src.starts_with("data:")
                    .then(|| "attachments/1-image.png".into())
            },
        );
        assert_eq!(note.markdown, "a![image](attachments/1-image.png)");
        assert_eq!((note.pictures, note.lost_pictures), (1, 1));
        assert_eq!(seen.len(), 2);
    }
}
