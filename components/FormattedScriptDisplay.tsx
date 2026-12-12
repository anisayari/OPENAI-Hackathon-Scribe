'use client';

import { useId, useMemo } from 'react';
import { sectionsFromScript, type Section } from '../lib/script-document';

interface FormattedScriptDisplayProps {
  title: string;
  script: Section[] | string | Record<string, unknown>;
  storyline?: { sections?: { content?: string; description?: string }[] } | null;
  duration?: number;
  onChange?: (content: string) => void;
}

function displaySections(script: FormattedScriptDisplayProps['script']): Section[] {
  if (Array.isArray(script)) return script;
  if (typeof script !== 'string') return sectionsFromScript(script);

  // Keep the introduction, scripts without timestamps, and blank lines inside each section.
  const sections: Section[] = [];
  let timestamp = '';
  let section = 'Section';
  let lines: string[] = [];
  function finish() {
    if (timestamp || lines.some(line => line.trim())) {
      sections.push({ timestamp, section, content: lines.join('\n') });
    }
    lines = [];
  }

  for (const line of script.split(/\r?\n/)) {
    const heading = /^(\d+:\d+|\d+-\d+\s*seconds?)[\s:-]*(.*?)$/i.exec(line);
    if (!heading) {
      lines.push(line);
      continue;
    }
    finish();
    timestamp = heading[1];
    section = heading[2] || 'Section';
  }
  finish();
  return sections;
}

function formatDuration(seconds: number) {
  const total = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function ScriptText({ content }: { content: string }) {
  // Capturing the whole cue keeps the original text, including repeated cues and trailing dialogue.
  return (
    <p className="whitespace-pre-wrap leading-relaxed text-gray-700">
      {content.split(/(\[visual:[^\[\]\r\n]*\])/i).map((part, index) => index % 2 === 0 ? part : (
        <span key={index} className="my-4 block border-l-4 border-blue-400 bg-blue-50 p-3 text-sm font-medium text-blue-800 sm:p-4">
          {part}
        </span>
      ))}
    </p>
  );
}

export default function FormattedScriptDisplay({
  title,
  script,
  storyline,
  duration = 1500,
  onChange,
}: FormattedScriptDisplayProps) {
  const prefix = 'preview-' + useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const sections = useMemo(() => displaySections(script), [script]);
  const counts = sections.map(({ content }) => content.match(/\S+/g)?.length ?? 0);

  function editSection(index: number, content: string) {
    if (!onChange || sections[index].content === content) return;
    const updated = sections.map((item, i) => {
      const body = i === index ? content : item.content;
      return item.timestamp ? `${item.timestamp}: ${item.section}\n${body}` : body;
    });
    onChange(updated.join('\n\n'));
  }

  return (
    <div className="mx-auto w-full min-w-0 max-w-4xl [overflow-wrap:anywhere]">
      <div className="mb-8 text-center">
        <h1 id={prefix} tabIndex={-1} className="mb-2 scroll-mt-4 text-2xl font-bold text-gray-900 sm:text-4xl">
          {title || 'Video Script'}
        </h1>
        <p className="text-sm text-gray-600 sm:text-base">
          Duration: {formatDuration(duration)} | Sections: {sections.length} | Words: {counts.reduce((sum, n) => sum + n, 0)}
        </p>
      </div>

      {sections.length > 0 && (
        <nav aria-label="Table of Contents" className="mb-8 rounded-lg bg-gray-50 p-3 sm:p-6">
          <h2 className="mb-4 text-xl font-semibold">Table of Contents</h2>
          <ul className="space-y-2">
            {sections.map((section, index) => (
              <li key={index}>
                <a
                  href={`#${prefix}-section-${index}`}
                  className="flex flex-col gap-1 py-1 text-blue-600 hover:text-blue-800 hover:underline sm:flex-row sm:items-baseline sm:gap-3"
                >
                  {section.timestamp && (
                    <span className="min-w-0 font-mono text-sm text-gray-500">{section.timestamp}</span>
                  )}
                  <span className="min-w-0">{section.section || `Section ${index + 1}`}</span>
                </a>
              </li>
            ))}
          </ul>
        </nav>
      )}

      <div className="space-y-8">
        {sections.map((section, index) => (
          <section
            key={index}
            id={`${prefix}-section-${index}`}
            tabIndex={-1}
            aria-labelledby={`${prefix}-heading-${index}`}
            className="min-w-0 scroll-mt-4 rounded-lg border border-gray-200 bg-white p-3 shadow-sm sm:p-6"
          >
            <div className="mb-4 border-b border-gray-200 pb-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 id={`${prefix}-heading-${index}`} className="min-w-0 max-w-full text-xl font-semibold text-gray-900 sm:text-2xl">
                  {section.section || `Section ${index + 1}`}
                </h3>
                {section.timestamp && (
                  <span className="min-w-0 max-w-full rounded bg-gray-100 px-3 py-1 font-mono text-sm text-gray-500">
                    {section.timestamp}
                  </span>
                )}
              </div>
              {storyline?.sections?.[index] && (
                <p className="mt-2 text-sm text-gray-600">
                  {storyline.sections[index].content || storyline.sections[index].description}
                </p>
              )}
            </div>

            {onChange ? (
              <textarea
                aria-labelledby={`${prefix}-heading-${index}`}
                className="min-h-32 w-full resize-y rounded border border-gray-200 p-2 text-gray-700"
                value={section.content}
                onChange={event => editSection(index, event.target.value)}
              />
            ) : (
              <div className="prose prose-lg max-w-none">
                <ScriptText content={section.content} />
              </div>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-gray-100 pt-4 text-sm text-gray-500">
              <span>Words: {counts[index]}</span>
              <span>Section {index + 1} of {sections.length}</span>
            </div>
          </section>
        ))}
      </div>

      <div className="mt-8 flex justify-center">
        <a href={`#${prefix}`} className="rounded-lg bg-gray-200 px-4 py-2 text-sm font-medium hover:bg-gray-300">
          Back to Top ↑
        </a>
      </div>
    </div>
  );
}
