// What an uploaded invoice file really is, from its first bytes (never from its name or the browser's
// word). Null for anything a supplier invoice can't be.
const at = (b, sig, i = 0) => sig.every((v, n) => b[i + n] === v);

/** @returns {{ kind: 'pdf'|'sheet'|'image'|'html'|'oldxls'|'heic', contentType: string, ext: string }|null} */
export function invoiceFileKind(bytes, name = '') {
  const b = bytes;
  if (!b?.byteLength) return null;
  const head = Buffer.from(b.subarray(0, 1024)).toString('latin1');
  if (head.includes('%PDF-')) return { kind: 'pdf', contentType: 'application/pdf', ext: 'pdf' };
  if (at(b, [0xff, 0xd8, 0xff])) return { kind: 'image', contentType: 'image/jpeg', ext: 'jpg' };
  if (at(b, [0x89, 0x50, 0x4e, 0x47])) return { kind: 'image', contentType: 'image/png', ext: 'png' };
  if (head.slice(4, 8) === 'ftyp' && /hei[cfx]|mif1|hevc/.test(head.slice(8, 32))) return { kind: 'heic', contentType: 'image/heic', ext: 'heic' };
  if (at(b, [0xd0, 0xcf, 0x11, 0xe0])) return { kind: 'oldxls', contentType: 'application/vnd.ms-excel', ext: 'xls' };
  if (at(b, [0x50, 0x4b, 0x03, 0x04])) {
    // A zip: only a workbook counts (Word files and plain zips do not).
    const names = Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString('latin1');
    return names.includes('xl/workbook') || names.includes('xl/worksheets/') ? { kind: 'sheet', contentType: XLSX, ext: 'xlsx' } : null;
  }
  // Text: a CSV, or the web page some suppliers send out as ".xls". Anything with a NUL (that is not
  // UTF-16 with its mark) is some other binary file.
  const utf16 = at(b, [0xff, 0xfe]) || at(b, [0xfe, 0xff]);
  if (!utf16 && head.includes('\0')) return null;
  if (/<(?:!doctype html|html|table|body|meta|\?xml)/i.test(head)) return { kind: 'html', contentType: 'text/html', ext: 'html' };
  return /\.(csv|tsv|txt|xls|xlsx)$/i.test(name) && /[,;\t\n]/.test(utf16 ? ',' : head) ? { kind: 'sheet', contentType: 'text/csv', ext: 'csv' } : null;
}

export const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
