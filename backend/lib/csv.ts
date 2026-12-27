/**
 * RFC 4180 CSV serialization helpers with CWE-1236 formula-injection mitigation.
 */

export function escapeCsvField(val: unknown): string {
  if (val === null || val === undefined) return '""';
  let str = String(val);
  // Neutralize spreadsheet formula triggers (=, @, tab, CR, or non-numeric +/-).
  if (/^[=@\t\r]/.test(str) || (/^[+-]/.test(str) && !/^[-+]?\d+(\.\d+)?$/.test(str.trim()))) {
    str = `'${str}`;
  }
  if (/[",\n\r]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return `"${str}"`;
}

export function generateCsv(data: Record<string, unknown>[], emptyHeaders?: string[]): string {
  if (data.length === 0) {
    if (!emptyHeaders || emptyHeaders.length === 0) return "";
    return emptyHeaders.map(escapeCsvField).join(",");
  }
  const headers = Object.keys(data[0]);
  const headerRow = headers.map(escapeCsvField).join(",");
  const dataRows = data.map((row) => headers.map((h) => escapeCsvField(row[h])).join(","));
  return [headerRow, ...dataRows].join("\r\n");
}

export function buildCsvDocument(data: Record<string, unknown>[], emptyHeaders?: string[]): string {
  return `\uFEFF${generateCsv(data, emptyHeaders)}`;
}
