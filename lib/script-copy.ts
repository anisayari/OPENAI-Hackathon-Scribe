import { isProject, MAX_SCRIPT_BYTES, type Project } from './project-stream';
import { openDocument } from './script-document';

type Manuscript = ReturnType<typeof openDocument>;

export function documentCopy({ title, content, storyline, targetDuration }: Manuscript, offline = false) {
  return { title, content, ...(!offline && { storyline, targetDuration }) };
}

export function creationPayload(record: Manuscript) {
  const copy = documentCopy(record);
  const expanded = { ...copy, script: record.sections };
  // Older consumers can still read the section cache for small documents.
  // The editor always rebuilds it from content, so never reject a valid
  // document solely because its text was repeated in the derived sections.
  return new Blob([JSON.stringify(expanded)]).size <= MAX_SCRIPT_BYTES ? expanded : copy;
}

function readCopy(data: unknown, loadImages: boolean): Project | null {
  if (!isProject(data)) return null;
  const source = isProject(data.fullData) ? { ...data.fullData, ...data } : data;
  const edited = 'content' in source;
  if (edited && (typeof source.title !== 'string' || typeof source.content !== 'string')) return null;
  if (!edited && !('script' in source) && !('Script' in source)) return null;
  if ('targetDuration' in source && (typeof source.targetDuration !== 'number' ||
    !Number.isInteger(source.targetDuration) || source.targetDuration < 1 || source.targetDuration > 86400)) return null;

  const record = openDocument(source);
  if ((!edited && !record.sections.length) || (source.content && !record.content)) return null;
  if (!loadImages && record.content.includes('<img')) {
    const template = document.createElement('template');
    template.innerHTML = record.content;
    template.content.querySelectorAll('img').forEach(image => image.replaceWith(image.alt || '[Image]'));
    record.content = template.innerHTML;
  }
  // Imported IDs, revisions and arbitrary generator metadata cannot turn a
  // local copy into a workspace link or grant permission to overwrite it.
  return documentCopy(record, !record.storyline && !('targetDuration' in source));
}

export async function readDocumentCopy(file: Blob, loadImages = false): Promise<Project> {
  if (!file.size || file.size > 8 * 1024 * 1024) throw new Error('Choose a non-empty copy up to 8 MiB.');
  try {
    const source = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer());
    const copy = readCopy(JSON.parse(source), loadImages);
    if (copy) return copy;
  } catch {
    // Parsing errors may contain private excerpts of the script.
  }
  throw new Error('Choose a valid Scribe draft or generated script in UTF-8 JSON.');
}
