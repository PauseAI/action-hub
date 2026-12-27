const csvField = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

export function toCsv(rows: (string | number | null)[][]): string {
  return rows.map((r) => r.map((v) => csvField(String(v ?? ''))).join(',')).join('\n')
}

/**
 * Text someone typed, made safe to open in a spreadsheet, where a cell starting with one of these
 * characters would run as a formula: it is marked as text with an apostrophe. A spreadsheet set to
 * split on semicolons or tabs does so inside the text too, and at each line break, so the start of
 * every such piece is marked.
 */
export const spreadsheetText = (v: string | null) =>
  v && v.replace(/(^|[;\t\r\n])([ "]*)(?=[=+\-@＝＋－＠])/g, "$1$2'")
