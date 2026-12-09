use orbit_core::Uuid;

const CONTEXT_MAX_CHARS: usize = 200;
const BLOCK_URL: &str = "orbit://block/";

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LinkTarget {
    /// `[[Name]]`, `[[Name|alias]]` or `[[Name#heading]]`: a vault file by its name.
    Wiki(String),
    /// `[label](orbit://block/<id>)`: any Orbit block.
    Block(Uuid),
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct MarkdownLink {
    pub target: LinkTarget,
    /// The line the link sits on, trimmed and shortened, shown in References.
    pub context: String,
}

/// Every wikilink and Orbit block link outside fenced code blocks, in reading order.
pub fn extract_links(markdown: &str) -> Vec<MarkdownLink> {
    let mut links = Vec::new();
    let mut in_fence = false;
    for line in markdown.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") || trimmed.starts_with("~~~") {
            in_fence = !in_fence;
            continue;
        }
        if in_fence {
            continue;
        }
        let context = shorten(&readable(line.trim()));
        links.extend(
            wiki_targets(line)
                .chain(block_targets(line))
                .map(|target| MarkdownLink {
                    target,
                    context: context.clone(),
                }),
        );
    }
    links
}

/// Rust note: `impl Iterator<Item = …> + '_` borrows `line`; the `'_` says the iterator
/// cannot outlive the string it reads from.
fn wiki_targets(line: &str) -> impl Iterator<Item = LinkTarget> + '_ {
    line.split("[[").skip(1).filter_map(|rest| {
        let inner = &rest[..rest.find("]]")?];
        // `\|` is how a wikilink with an alias is escaped inside a table.
        let name = inner
            .split(['|', '#'])
            .next()?
            .trim_end_matches('\\')
            .trim();
        let name = name.strip_suffix(".md").unwrap_or(name);
        (!name.is_empty()).then(|| LinkTarget::Wiki(name.to_owned()))
    })
}

fn block_targets(line: &str) -> impl Iterator<Item = LinkTarget> + '_ {
    line.split(BLOCK_URL).skip(1).filter_map(|rest| {
        let id = rest.get(..36)?;
        Uuid::parse_str(id).ok().map(LinkTarget::Block)
    })
}

/// `[Label](orbit://block/<id>)` → `Label`, so References show a sentence, not Markdown.
fn readable(line: &str) -> String {
    let mut out = String::with_capacity(line.len());
    let mut rest = line;
    while let Some(url_at) = rest.find(&format!("]({BLOCK_URL}")) {
        let Some(label_at) = rest[..url_at].rfind('[') else {
            break;
        };
        let after_url = &rest[url_at + 2..];
        let Some(close) = after_url.find(')') else {
            break;
        };
        out.push_str(&rest[..label_at]);
        out.push_str(&rest[label_at + 1..url_at]);
        rest = &after_url[close + 1..];
    }
    out.push_str(rest);
    out
}

fn shorten(text: &str) -> String {
    match text.char_indices().nth(CONTEXT_MAX_CHARS) {
        Some((cut, _)) => format!("{}…", &text[..cut]),
        None => text.to_owned(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn targets(markdown: &str) -> Vec<LinkTarget> {
        extract_links(markdown)
            .into_iter()
            .map(|link| link.target)
            .collect()
    }

    #[test]
    fn reads_wikilinks_with_aliases_and_headings() {
        assert_eq!(
            targets("See [[Plan]], [[Roadmap|the roadmap]] and [[Notes#Todo]]."),
            vec![
                LinkTarget::Wiki("Plan".into()),
                LinkTarget::Wiki("Roadmap".into()),
                LinkTarget::Wiki("Notes".into()),
            ]
        );
    }

    #[test]
    fn reads_wikilinks_with_a_path_an_extension_or_a_table_escape() {
        assert_eq!(
            targets("[[Projets/Plan]] [[Plan.md]]\n| [[Plan\\|the plan]] |"),
            vec![
                LinkTarget::Wiki("Projets/Plan".into()),
                LinkTarget::Wiki("Plan".into()),
                LinkTarget::Wiki("Plan".into()),
            ]
        );
    }

    #[test]
    fn reads_orbit_block_links() {
        let id = Uuid::now_v7();
        assert_eq!(
            targets(&format!("Done in [Ship it](orbit://block/{id}).")),
            vec![LinkTarget::Block(id)]
        );
        assert!(targets("[x](orbit://block/not-an-id)").is_empty());
    }

    #[test]
    fn ignores_code_blocks_and_broken_syntax() {
        let markdown = "```\n[[Inside code]]\n```\n[[Open\n[[ ]] and [[Real]]";
        assert_eq!(targets(markdown), vec![LinkTarget::Wiki("Real".into())]);
    }

    #[test]
    fn context_shows_labels_instead_of_orbit_urls() {
        let id = Uuid::now_v7();
        let links = extract_links(&format!("Voir [Plan](orbit://block/{id}) et [[Notes]]."));
        assert_eq!(links[0].context, "Voir Plan et [[Notes]].");
    }

    #[test]
    fn keeps_the_line_as_context() {
        let links = extract_links("# Title\n  - follow up with [[Camille]]  \n");
        assert_eq!(links[0].context, "- follow up with [[Camille]]");
        let long = format!("{} [[X]]", "é".repeat(300));
        assert!(extract_links(&long)[0].context.ends_with('…'));
    }
}
