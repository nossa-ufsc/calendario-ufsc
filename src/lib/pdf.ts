import { extractText, getDocumentProxy } from 'unpdf';

export const MAX_PDF_PAGES = 40;
export const MAX_EXTRACTED_TEXT_LENGTH = 500_000;

export function temAssinaturaPdf(buf: Uint8Array): boolean {
  return (
    buf.byteLength >= 5 &&
    buf[0] === 0x25 && // %
    buf[1] === 0x50 && // P
    buf[2] === 0x44 && // D
    buf[3] === 0x46 && // F
    buf[4] === 0x2d    // -
  );
}

/** Texto corrido do PDF (páginas mescladas). pdf.js desanexa o buffer → clonar. */
export async function extrairTexto(
  buf: Uint8Array,
  opts: { maxPages?: number; maxTextLength?: number } = {}
): Promise<string> {
  if (!temAssinaturaPdf(buf)) {
    throw new Error('Arquivo inválido: cabeçalho %PDF- ausente');
  }
  const maxPages = opts.maxPages ?? MAX_PDF_PAGES;
  const maxTextLength = opts.maxTextLength ?? MAX_EXTRACTED_TEXT_LENGTH;

  const pdf = await getDocumentProxy(buf.slice());
  if (pdf.numPages > maxPages) {
    throw new Error(`PDF excede o limite de páginas (${pdf.numPages} > ${maxPages})`);
  }
  const { text } = await extractText(pdf, { mergePages: true });
  if (text.length > maxTextLength) {
    throw new Error(`Texto extraído do PDF excede o limite (${text.length} > ${maxTextLength} caracteres)`);
  }
  return text;
}
