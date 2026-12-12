import { isProject, type Project } from './project-stream';

export interface Section {
  timestamp: string;
  section: string;
  content: string;
}

function text(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(text).filter(Boolean).join('\n');
  if (isProject(value)) return text(value.content ?? value.contenu ?? value.text ?? value.description);
  return '';
}

function escape(value: string) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r?\n/g, '<br>');
}

// Only toolbar formatting survives. Strip active attributes and unsafe media from
// saved HTML into the contentEditable element.
export function cleanDocument(html: string): string {
  const template = document.createElement('template');
  template.innerHTML = html;
  const allowed = 'p,br,div,b,strong,i,em,u,ol,ul,li,h1,h2,h3,h4,h5,h6,blockquote,code,pre,sub,sup,s';
  template.content.querySelectorAll('script,style,svg,math,object,iframe,template').forEach(node => node.remove());
  for (const element of Array.from(template.content.querySelectorAll('*'))) {
    if (element instanceof HTMLImageElement && /^https:\/\//i.test(element.getAttribute('src') || '')) {
      const url = URL.canParse(element.src) ? new URL(element.src) : null;
      if (url && !url.username && !url.password) {
        const clean = template.content.ownerDocument.createElement('img');
        clean.src = url.href;
        clean.alt = element.alt;
        clean.setAttribute('referrerpolicy', 'no-referrer');
        clean.setAttribute('loading', 'lazy');
        element.replaceWith(clean);
        continue;
      }
    }
    if (!element.matches(allowed) || element.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
      element.replaceWith(...Array.from(element.childNodes));
      continue;
    }
    for (const attribute of Array.from(element.attributes)) element.removeAttribute(attribute.name);
  }
  return template.innerHTML;
}

// The two generators use clock ranges ("0:00-0:15") and offsets
// ("0-15 seconds"). The editor separates a timestamp and title with an em dash.
const timestampPrefix = /^(\d+(?::\d{2}){1,2}(?:\s*[-–—]\s*\d+(?::\d{2}){1,2})?|\d+(?:\s*[-–—]\s*\d+)?\s*(?:s|seconds?|secondes?))\s*(?:[:–—-]\s*|$)/i;

function scriptBlocks(script: string) {
  const blocks: string[] = [];
  let lines: string[] = [];
  let grouped = false;
  function flush() {
    const block = lines.join('\n').trim();
    if (block) blocks.push(block);
    lines = [];
  }
  for (const line of script.split(/\r?\n/)) {
    const value = line.trim();
    const prefix = timestampPrefix.exec(value);
    const heading = /^#{1,6}\s+/.test(value);
    if (prefix || heading) {
      flush();
      // Advanced scripts contain several paragraphs under each named scene.
      grouped = heading || value.slice(prefix?.[0].length).startsWith('(');
    }
    if (!value && !grouped) flush();
    else lines.push(line);
  }
  flush();
  return blocks;
}

export function sectionsFromScript(script: unknown): Section[] {
  let inputs: [string, unknown][];
  if (Array.isArray(script)) inputs = script.map(item => ['', item]);
  else if (isProject(script)) inputs = Object.entries(script).sort(([a], [b]) =>
    a.localeCompare(b, 'en', { numeric: true }));
  else inputs = scriptBlocks(text(script)).map(block => ['', block]);
  return inputs.flatMap(([label, item], index) => {
    const value = isProject(item) ? item : {};
    let content = text(item).trim();
    if (!content) return [];
    const supplied = text(value.timestamp).trim();
    const prefix = supplied ? null : timestampPrefix.exec(content);
    const labelTiming = /[:a-z]/i.test(label) && readTiming(label) ? label : '';
    const timestamp = supplied || prefix?.[1] || labelTiming;
    content = content.slice(prefix?.[0].length ?? 0);
    const heading = prefix ? /^\(([^)\n]+)\)\s*/.exec(content) : /^#{1,6}\s+([^\n]+)\n+/.exec(content);
    const title = text(value.section ?? value.title ?? value.name).trim();
    if (!title && heading) content = content.slice(heading[0].length);
    return [{
      timestamp: /^\d+(?:\s*[-–—]\s*\d+)?$/.test(timestamp) ? timestamp + 's' : timestamp,
      section: title || heading?.[1] || label || 'Section ' + (index + 1),
      content,
    }];
  });
}

export function sectionsFromEditor(html: string): Section[] {
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll('script,style,svg,math,object,iframe,template').forEach(node => node.remove());
  template.content.querySelectorAll('br').forEach(node => node.replaceWith('\n'));
  const sections: Section[] = [];
  let heading = '';
  let parts: string[] = [];
  function flush() {
    const content = parts.join('').replace(/\n{3,}/g, '\n\n').trim();
    parts = [];
    if (!heading) {
      for (const section of sectionsFromScript(content)) sections.push(section);
      return;
    }
    const prefix = timestampPrefix.exec(heading);
    sections.push({
      timestamp: prefix?.[1] || '',
      section: heading.slice(prefix?.[0].length ?? 0).trim() || heading,
      content,
    });
  }
  function visit(node: Node) {
    if (node.nodeName === '#text') {
      parts.push(node.textContent || '');
    } else if (/^H[1-6]$/.test(node.nodeName)) {
      flush();
      heading = node.textContent?.trim() || '';
    } else {
      const block = /^(P|DIV|LI|PRE|BLOCKQUOTE)$/.test(node.nodeName);
      if (block) parts.push('\n\n');
      node.childNodes.forEach(visit);
      if (block) parts.push('\n\n');
    }
  }
  visit(template.content);
  flush();
  return sections;
}

function seconds(value: string) {
  if (!/^\d+(?::[0-5]\d){0,2}$/.test(value)) return null;
  const result = value.split(':').reduce((total, part) => total * 60 + Number(part), 0);
  return Number.isSafeInteger(result) ? result : null;
}

function readTiming(value: string) {
  const raw = value.trim().replace(/\s*(?:s|seconds?|secondes?)$/i, '');
  const parts = raw.split(/\s*[-–—]\s*/);
  const start = seconds(parts[0]);
  if (start === null || parts.length > 2) return null;
  if (parts.length === 1) return { start, end: null };
  const end = seconds(parts[1]);
  return end !== null && end > start ? { start, end } : null;
}

export function buildTimeline(sections: Section[], totalDuration: number) {
  const target = Number.isFinite(totalDuration) && totalDuration > 0 ? totalDuration : 0;
  const entries = sections.map(section => {
    const timing = readTiming(section.timestamp);
    return {
      ...section, start: timing?.start ?? null, end: timing?.end ?? null,
      suppliedStart: Boolean(timing), estimated: false,
      words: section.content.match(/\S+/g)?.length || 0,
    };
  });
  // Keep the entire supplied range visible even if the script exceeds its target.
  const duration = entries.reduce((max, entry) => Math.max(max, entry.end ?? entry.start ?? 0), target);
  let cursor = 0;
  for (let i = 0; i < entries.length;) {
    const current = entries[i];
    if (current.end !== null) {
      cursor = Math.max(cursor, current.end);
      i++;
      continue;
    }
    // Divide only unassigned time up to the next supplied start. Leave a
    // section untimed if the neighboring timestamps leave it no space.
    let next = i + 1;
    while (next < entries.length && !entries[next].suppliedStart) next++;
    const from = current.start ?? cursor;
    const until = entries[next]?.start ?? duration;
    if (until > from && from >= cursor) {
      const group = entries.slice(i, next);
      const weight = group.reduce((sum, entry) => sum + Math.max(1, entry.words), 0);
      let used = 0;
      for (const entry of group) {
        entry.start = from + (until - from) * (used / weight);
        used += Math.max(1, entry.words);
        entry.end = used === weight ? until : from + (until - from) * (used / weight);
        entry.estimated = true;
      }
      cursor = until;
    }
    i = next;
  }
  return { entries, duration, target };
}

export function openDocument(data: Project) {
  const source = isProject(data.fullData) ? { ...data.fullData, ...data } : data;
  // The edited body is authoritative, even inside legacy fullData and even
  // if deliberately empty. Rebuild the preview and timeline from that body.
  const edited = typeof source.content === 'string' ? cleanDocument(source.content) : null;
  const sections = edited === null
    ? sectionsFromScript(source.script ?? source.Script)
    : sectionsFromEditor(edited);
  const content = edited ?? sections.map(({ timestamp, section, content }) => {
    const heading = [timestamp, section !== timestamp ? section : ''].filter(Boolean).join(' — ');
    return '<h2>' + escape(heading) + '</h2><p>' + escape(content) + '</p>';
  }).join('');
  const plan = source.storyline ?? source.Storyline ?? source['Storyline Structure'];
  const list = Array.isArray(plan) ? plan : isProject(plan) && Array.isArray(plan.sections) ? plan.sections : [];
  const outline = list.filter(isProject).map((part, index) => ({
    nom: text(part.nom ?? part.name) || 'Section ' + (index + 1),
    duree_sec: text(part.duree_sec ?? part.duration ?? part.duree_max_sec ?? part.duree_moyenne_sec),
    objectifs: Array.isArray(part.objectifs) ? part.objectifs.map(text) : [],
    content: text(part),
  }));
  return {
    title: typeof source.title === 'string' ? source.title : text(source.title ?? source.Title) || 'Untitled Script',
    content, sections, storyline: outline.length ? { sections: outline } : null,
    targetDuration: typeof source.targetDuration === 'number' && source.targetDuration > 0 ? source.targetDuration : 1500,
  };
}
