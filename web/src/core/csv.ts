/** A number, text, or null for what is not known. */
export type Field = number | string | null | undefined;

/* A spreadsheet runs text that starts like this as a formula. An apostrophe in front makes it text again. */
const FORMULA = /^\s*[=+\-@]|^[\t\r\n]/;
function field(v: Field): string {
  if (v == null) return "";
  if (typeof v === "number") return Number.isFinite(v) ? String(+v.toFixed(3)) : "";
  const safe = FORMULA.test(v) ? `'${v}` : v;
  return /[",;\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe;
}
/** Rows as CSV (RFC 4180), the headings first. Numbers have a point, no separators, and at most three decimals. */
export const toCsv = (rows: Field[][]) => rows.map(r => r.map(field).join(",") + "\r\n").join("");

/** Hands the rows to the browser as a file to keep. */
export function downloadCsv(name: string, rows: Field[][]) {
  // Without the mark at the start Excel does not read it as UTF-8, and spoils signs such as €.
  const url = URL.createObjectURL(new Blob(["\uFEFF", toCsv(rows)], { type: "text/csv;charset=utf-8" })), a = document.createElement("a");
  a.href = url; a.download = name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
