'use client';

import { useId } from 'react';
import { buildTimeline, type Section } from '../lib/script-document';

interface TimelineProps {
  sections: Section[];
  totalDuration: number;
}

const colors = ['bg-blue-700', 'bg-teal-700', 'bg-indigo-700', 'bg-amber-700'];

function clock(seconds: number) {
  const ticks = Math.round(seconds * 100);
  const minutes = Math.floor(ticks / 6000);
  const remainder = Math.floor(ticks / 100) % 60;
  const fraction = String(ticks % 100).padStart(2, '0').replace(/0+$/, '');
  return minutes + ':' + String(remainder).padStart(2, '0') + (fraction ? '.' + fraction : '');
}

type Entry = ReturnType<typeof buildTimeline>['entries'][number];

function timing(entry: Entry) {
  if (entry.start === null) return 'No time available';
  if (entry.end === null) return 'Starts at ' + clock(entry.start) + ' · End unknown';
  const range = clock(entry.start) + ' – ' + clock(entry.end);
  if (!entry.estimated) return range;
  if (entry.suppliedStart) return 'Starts at ' + clock(entry.start) + ' · Estimated end ' + clock(entry.end);
  return 'Estimated ' + range;
}

export default function Timeline({ sections, totalDuration }: TimelineProps) {
  const id = useId();
  const { entries, duration, target } = buildTimeline(sections, totalDuration);
  if (!entries.length) {
    return <p role="status" className="px-4 py-12 text-center text-gray-600">
      Write a paragraph or add a heading in Document to start your timeline.
    </p>;
  }
  const words = entries.reduce((sum, entry) => sum + entry.words, 0);
  return (
    <section aria-labelledby={id} className="mx-auto w-full max-w-4xl px-3 pb-14 sm:px-5 [overflow-wrap:anywhere]">
      <div className="rounded-xl border border-gray-200 bg-white p-4 sm:p-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id={id} className="text-xl font-semibold text-gray-950">Video timeline</h2>
            <p className="mt-1 text-sm text-gray-600">
              {entries.length} {entries.length === 1 ? 'section' : 'sections'} · {words} {words === 1 ? 'word' : 'words'}
            </p>
          </div>
          {target > 0 && <p className="text-sm text-gray-600">
            Target <strong className="ml-1 font-mono text-lg text-gray-950">{clock(target)}</strong>
          </p>}
        </div>
        {duration > 0 && (
          <div aria-hidden="true" className="mt-5">
            <div className="relative h-5 overflow-hidden rounded-md bg-gray-100">
              {entries.map(({ start, end, estimated }, index) => (
                start !== null && end !== null && (
                  <span key={index}
                    className={`absolute inset-y-0 border-r border-white ${colors[index % colors.length]} ${estimated ? 'opacity-50' : ''}`}
                    style={{ left: (start / duration) * 100 + '%', width: ((end - start) / duration) * 100 + '%' }}
                  />
                )
              ))}
            </div>
            <div className="mt-1 flex justify-between font-mono text-xs text-gray-600">
              <span>0:00</span><span>{clock(duration / 2)}</span><span>{clock(duration)}</span>
            </div>
          </div>
        )}
        {target > 0 && duration > target && <p className="mt-3 text-sm text-amber-800">
          The script extends beyond the target duration.
        </p>}
        {entries.some(entry => entry.estimated) && <p className="mt-3 text-sm text-gray-600">
          Lighter segments show estimated timing. Available time is divided by word count between known timestamps.
        </p>}
        {entries.length > 2 && (
          <form className="mt-4 flex min-w-0 items-end gap-2" onSubmit={event => {
            event.preventDefault();
            const key = new FormData(event.currentTarget).get('section');
            const detail = document.getElementById(id + '-' + key);
            if (detail instanceof HTMLDetailsElement) {
              detail.open = true;
              detail.querySelector('summary')?.focus();
              detail.scrollIntoView({ block: 'start' });
            }
          }}>
            <label className="min-w-0 flex-1 text-sm font-medium text-gray-800">
              Jump to section
              <select name="section" className="mt-1 block min-h-11 w-full rounded-md border border-gray-300 bg-white px-2">
                {entries.map((entry, index) => <option key={index} value={index}>{index + 1}. {entry.section}</option>)}
              </select>
            </label>
            <button type="submit" className="min-h-11 rounded-md bg-gray-900 px-4 text-sm font-medium text-white hover:bg-gray-700">
              Go
            </button>
          </form>
        )}
      </div>
      <ol className="mt-4 space-y-3">
        {entries.map((entry, index) => (
          <li key={index}>
            <details id={id + '-' + index} open={index === 0} className="group scroll-mt-4 rounded-xl border border-gray-200 bg-white">
              <summary className="flex cursor-pointer list-none items-center gap-3 rounded-xl p-4 focus-visible:outline-2 focus-visible:outline-blue-700 sm:px-6">
                <span className={`min-w-8 shrink-0 rounded-md px-2 py-1 text-center text-sm font-semibold text-white ${colors[index % colors.length]}`}>
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block font-semibold text-gray-950">{entry.section}</span>
                  <span className="mt-1 block text-sm tabular-nums text-gray-600">{timing(entry)}</span>
                  {entry.timestamp && !entry.suppliedStart && <span className="block text-xs text-amber-800">
                    Unrecognized timing “{entry.timestamp}”
                  </span>}
                </span>
                <svg aria-hidden="true" className="size-5 shrink-0 text-gray-600 group-open:rotate-180" viewBox="0 0 20 20" fill="none">
                  <path d="m5 7 5 5 5-5" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" />
                </svg>
              </summary>
              <p className="whitespace-pre-wrap border-t border-gray-100 p-4 text-base leading-7 text-gray-800 sm:px-6">
                {entry.content || 'No text in this section.'}
              </p>
            </details>
          </li>
        ))}
      </ol>
    </section>
  );
}
