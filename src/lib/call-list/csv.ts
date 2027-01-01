/** A spreadsheet runs a cell that starts with one of these as a formula, and a lead can type anything. */
const cell = (v: string) => `"${(/^[=+\-@\t\r]/.test(v) ? `'${v}` : v).replace(/"/g, '""')}"`

export const toCsv = (rows: string[][]) => `\uFEFF${rows.map((r) => r.map(cell).join(',')).join('\r\n')}`
