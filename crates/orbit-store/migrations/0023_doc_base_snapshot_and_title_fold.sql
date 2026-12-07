-- A Markdown-only save (Claude through MCP) parks the last Loro snapshot here, so the editor
-- applies that Markdown on top of the same history instead of starting a second one.
ALTER TABLE doc_contents ADD COLUMN base_snapshot BLOB;

-- `search_title` now folds œ, æ and ß; emptied titles are refolded at open.
UPDATE blocks SET search_title = ''
WHERE instr(title, 'œ') OR instr(title, 'Œ') OR instr(title, 'æ') OR instr(title, 'Æ')
   OR instr(title, 'ß');
