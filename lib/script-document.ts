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

export function sectionsFromScript(script: unknown): Section[] {
  let inputs: [string, unknown][];
  if (Array.isArray(script)) inputs = script.map(item => ['', item]);
  else if (isProject(script)) inputs = Object.entries(script).sort(([a], [b]) =>
    a.localeCompare(b, 'en', { numeric: true }));
  else inputs = text(script).split(/\r?\n\s*\r?\n/).map(block => ['', block]);
  return inputs.flatMap(([label, item], index) => {
    const value = isProject(item) ? item : {};
    const content = text(item).trim();
    if (!content) return [];
    const match = /^(\d+:\d{2}|\d+\s*-\s*\d+\s*seconds?)\s*[:–-]\s*/i.exec(content);
    return [{
      timestamp: text(value.timestamp) || label || match?.[1] || '',
      section: text(value.section ?? value.title ?? value.name) || label || 'Section ' + (index + 1),
      content: content.slice(match?.[0].length ?? 0),
    }];
  });
}

export function sectionsFromEditor(html: string) {
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll('br').forEach(node => node.replaceWith('\n'));
  template.content.querySelectorAll('p,li,div,h1,h2,h3').forEach(node => node.append('\n\n'));
  return sectionsFromScript(template.content.textContent || '');
}

export function openDocument(data: Project) {
  const source = isProject(data.fullData) ? { ...data.fullData, ...data } : data;
  const sections = sectionsFromScript(source.script ?? source.Script);
  // A saved empty string is intentional. The original generation must not
  // reappear when someone deletes all of the text and reopens the document.
  const content = typeof source.content === 'string'
    ? cleanDocument(source.content)
    : sections.map(({ timestamp, section, content }) => {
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
    title: text(source.title ?? source.Title) || 'Untitled Script',
    content, sections, storyline: outline.length ? { sections: outline } : null,
    targetDuration: typeof source.targetDuration === 'number' && source.targetDuration > 0 ? source.targetDuration : 1500,
  };
}
