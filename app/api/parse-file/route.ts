import { extractRawText } from 'mammoth';
import { json } from '../../../lib/project-api';

export const runtime = 'nodejs';
const maximum = 5 * 1024 * 1024;

async function pdfText(file: File) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const job = getDocument({
    data: new Uint8Array(await file.arrayBuffer()), useSystemFonts: false, disableFontFace: true,
  });
  const result: string[] = [];
  let length = 0;
  try {
    const source = await job.promise;
    if (source.numPages > 100) throw new RangeError();
    for (let number = 1; number <= source.numPages; number++) {
      const page = await source.getPage(number);
      try {
        const { items } = await page.getTextContent();
        let line = '';
        let last = 0;
        for (const token of items) {
          if (!('str' in token)) continue;
          if (last && token.height && last - token.transform[5] > token.height * 1.8) line += '\n\n';
          if (token.str) last = token.transform[5];
          line += token.str;
          if (token.hasEOL) line += '\n';
        }
        length += line.length;
        if (length > 500000) throw new RangeError();
        result.push(line.trim());
      } finally { page.cleanup(); }
    }
    return result.join('\n\n');
  } finally { await job.destroy(); }
}

export async function POST(request: Request) {
  try {
    const length = Number(request.headers.get('content-length'));
    if (!Number.isSafeInteger(length) || length < 1) return json({ error: 'Content-Length required.' }, 411);
    if (length > maximum + 65536) return json({ error: 'Upload exceeds 5 MiB.' }, 413);
    const files = (await request.formData()).getAll('file');
    const file = files[0];
    if (files.length !== 1 || typeof file === 'string') return json({ error: 'Choose one document.' }, 400);
    if (file.size > maximum) return json({ error: 'Upload exceeds 5 MiB.' }, 413);

    let raw: string;
    if (/\.txt$/i.test(file.name)) {
      raw = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    } else if (/\.docx$/i.test(file.name)) {
      const buffer = Buffer.from(await file.arrayBuffer());
      raw = (await extractRawText({ buffer })).value;
    } else if (/\.pdf$/i.test(file.name)) {
      raw = await pdfText(file);
    } else return json({ error: 'Use TXT, PDF or DOCX.' }, 415);

    const content = raw.replace(/\r\n?/g, '\n').trim();
    if (content.length > 500000) throw new RangeError();
    if (content.includes('\0') || content.length < 100) return json({ error: 'Provide at least 100 characters of selectable text.' }, 422);
    return json({ fileName: file.name, content, wordCount: content.split(/\s+/).length });
  } catch (error) {
    return error instanceof RangeError
      ? json({ error: 'Limit samples to 500,000 characters or 100 PDF pages.' }, 413)
      : json({ error: 'Unable to read the selected document.' }, 422);
  }
}
