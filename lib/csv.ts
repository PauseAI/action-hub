const csvField = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

export function toCsv(rows: (string | number | null)[][]): string {
  return rows.map((r) => r.map((v) => csvField(String(v ?? ''))).join(',')).join('\n')
}

/**
 * Text someone typed, made safe to open in a spreadsheet: a cell starting with one of these
 * characters would run as a formula, so it is marked as text with a leading apostrophe.
 */
export const spreadsheetText = (v: string | null) => (v && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v)
