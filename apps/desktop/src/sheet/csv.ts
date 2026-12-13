export interface CsvFile {
  rows: string[][];
  delimiter: string;
  lineEnding: string;
  trailingNewline: boolean;
}

const DELIMITERS = [",", ";", "\t"];

function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/, 1)[0] ?? "";
  const unquoted = firstLine.replace(/"[^"]*"/g, "");
  let best = ",";
  let bestCount = 0;
  for (const delimiter of DELIMITERS) {
    const count = unquoted.split(delimiter).length - 1;
    if (count > bestCount) {
      best = delimiter;
      bestCount = count;
    }
  }
  return best;
}

/** RFC 4180 parse that keeps the delimiter, line ending and ragged rows so `toCsv` writes the same bytes back. */
export function parseCsv(text: string, delimiter = detectDelimiter(text)): CsvFile {
  const lineEnding = text.includes("\r\n") ? "\r\n" : "\n";
  const trailingNewline = text.endsWith("\n");
  const body = trailingNewline ? text.slice(0, text.endsWith("\r\n") ? -2 : -1) : text;
  const rows: string[][] = [];
  if (body === "" && !trailingNewline) return { rows, delimiter, lineEnding, trailingNewline };

  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let index = 0; index < body.length; index++) {
    const char = body[index];
    if (quoted) {
      if (char === '"' && body[index + 1] === '"') {
        cell += '"';
        index++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"' && cell === "") {
      quoted = true;
    } else if (char === delimiter) {
      row.push(cell);
      cell = "";
    } else if (char === "\n" || (char === "\r" && body[index + 1] === "\n")) {
      if (char === "\r") index++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  row.push(cell);
  rows.push(row);
  return { rows, delimiter, lineEnding, trailingNewline };
}

function quote(cell: string, delimiter: string): string {
  const needsQuotes =
    cell.includes(delimiter) || cell.includes('"') || cell.includes("\n") || cell.includes("\r");
  return needsQuotes ? `"${cell.replaceAll('"', '""')}"` : cell;
}

export function toCsv(file: CsvFile): string {
  const text = file.rows
    .map((row) => row.map((cell) => quote(cell, file.delimiter)).join(file.delimiter))
    .join(file.lineEnding);
  return file.trailingNewline ? text + file.lineEnding : text;
}

/** Excel and Sheets put a TSV block on the clipboard; quoted cells carry tabs or newlines. */
export function parseTsv(text: string): string[][] {
  return parseCsv(text.replace(/\r?\n$/, ""), "\t").rows;
}

export function toTsv(rows: string[][]): string {
  return rows.map((row) => row.map((cell) => quote(cell, "\t")).join("\t")).join("\n");
}
