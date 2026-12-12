'use client';

import Link from 'next/link';
import { Suspense, useState, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { FirestoreSync, type Changes, type SyncState } from '@/lib/firestore-sync';
import { cleanDocument, openDocument, sectionsFromEditor } from '@/lib/script-document';
import { isProject, projectUrl, validId, type Project } from '@/lib/project-stream';
import DocumentEditor from '@/components/DocumentEditor';
import FormattedScriptDisplay from '@/components/FormattedScriptDisplay';
import Header from '@/components/Header';
import Timeline from '@/components/Timeline';
import ScriptImageGenerator from '@/components/ScriptImageGenerator';

type Manuscript = ReturnType<typeof openDocument>;
type Stage = SyncState | 'local' | 'stale' | 'unavailable';
const labels: Record<Stage, string> = {
  pending: 'Changes pending',
  saving: 'Saving…',
  saved: 'Saved',
  failed: 'Save failed. Keep this tab open and retry.',
  local: 'Draft in this tab only',
  stale: 'Recovered edits. The server copy has changed. Check both versions before saving.',
  unavailable: 'Browser storage unavailable. Download a copy before leaving.',
};

export default function DocPage() {
  return <Suspense fallback={<p role="status">Opening script…</p>}><DocumentRoute /></Suspense>;
}

function DocumentRoute() {
  const params = useSearchParams();
  return <Workspace key={params.toString()} id={params.get('id')} draft={params.get('draft')} legacy={params.get('data')} />;
}

function Workspace({ id, draft, legacy }: { id: string | null; draft: string | null; legacy: string | null }) {
  const router = useRouter();
  const [record, setRecord] = useState<Manuscript | null>(null);
  const [problem, setProblem] = useState('');
  const [status, setStatus] = useState<Stage>('saved');
  const [isListening, setIsListening] = useState(false);
  const [showStoryline, setShowStoryline] = useState(true);
  const [viewMode, setViewMode] = useState<'doc' | 'timeline' | 'images' | 'preview'>('doc');
  const latest = useRef<Manuscript | null>(null);
  const original = useRef<Project>({});
  const active = useRef(false);
  const creating = useRef(false);
  const key = id ? 'scribe:pending:' + id : 'scribe:draft:' + draft;

  useEffect(() => {
    const controller = new AbortController();
    active.current = true;
    async function initialize() {
      if ((id !== null && !validId(id)) || (draft !== null && !validId(draft))) throw new Error();
      if (!id && !draft) {
        // URLSearchParams has already decoded legacy links once.
        const data = legacy ? JSON.parse(legacy) : { title: 'Untitled Script', content: '' };
        if (!isProject(data)) throw new Error();
        if (!controller.signal.aborted) router.replace(projectUrl(data));
        return;
      }
      const saved = id ? await FirestoreSync.loadScript(id, controller.signal) : null;
      if (controller.signal.aborted) return;
      if (id && !saved) throw new Error();
      let recovery: unknown;
      try {
        recovery = JSON.parse(sessionStorage.getItem(key) || 'null');
      } catch {
        if (!saved) throw new Error();
      }
      const recovered = isProject(recovery) ? recovery : null;
      if (!saved && !recovered) throw new Error();
      original.current = saved ?? recovered ?? {};
      const source = { ...saved, ...recovered };
      const content = openDocument(source);
      if (typeof source.content === 'string') content.sections = sectionsFromEditor(content.content);
      latest.current = content;
      setRecord(content);
      if (!id) setStatus('local');
      else if (recovered) setStatus(saved?.updatedAt === recovered.updatedAt ? 'failed' : 'stale');
    }
    initialize().catch(() => {
      if (!controller.signal.aborted) setProblem('This script could not be opened. Check your connection or open the draft in its original tab.');
    });
    function flush() { if (id) void FirestoreSync.flush(id); }
    function onVisibility() { if (document.visibilityState === 'hidden') flush(); }
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      active.current = false;
      controller.abort();
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      flush();
    };
  }, [id, draft, legacy, key, router]);

  function update(patch: Changes) {
    if (!latest.current || creating.current) return;
    const updated = { ...latest.current, ...patch };
    if (patch.content !== undefined) updated.sections = sectionsFromEditor(patch.content);
    latest.current = updated;
    setRecord(updated);
    const snapshot = { title: updated.title, content: updated.content };
    let backup = true;
    try {
      const storage = id ? { updatedAt: original.current.updatedAt } : original.current;
      sessionStorage.setItem(key, JSON.stringify({ ...storage, ...snapshot }));
    } catch {
      backup = false;
      setStatus('unavailable');
    }
    if (!id || status === 'stale') return;
    FirestoreSync.autoSave(id, snapshot, 1200, state => {
      if (state === 'saved') {
        try {
          const stored = JSON.parse(sessionStorage.getItem(key) || 'null');
          if (stored?.content === snapshot.content && stored?.title === snapshot.title) sessionStorage.removeItem(key);
        } catch { /* The remote write already succeeded. */ }
      }
      if (active.current) setStatus(!backup && state === 'failed' ? 'unavailable' : state);
    });
  }

  async function saveNow() {
    const current = latest.current;
    if (!current || creating.current) return;
    if (id) {
      if (status === 'stale' && !confirm('Overwrite the server copy with your recovered edits?')) return;
      setStatus('saving');
      const ok = await FirestoreSync.updateScript(id, { title: current.title, content: current.content });
      if (!ok) return setStatus('failed');
      if (latest.current === current) {
        try { sessionStorage.removeItem(key); } catch { /* Saved remotely. */ }
        setStatus('saved');
      }
      return;
    }
    creating.current = true;
    setStatus('saving');
    const savedId = await FirestoreSync.saveScript({
      title: current.title, content: current.content, script: current.sections,
      storyline: current.storyline, targetDuration: current.targetDuration,
    });
    if (!savedId) {
      creating.current = false;
      setStatus('failed');
      return;
    }
    try { sessionStorage.removeItem(key); } catch { /* Saved remotely. */ }
    if (active.current) router.replace('/doc?id=' + savedId);
  }

  if (problem) return <main className="p-8"><p role="alert">{problem}</p><Link href="/">Back to scripts</Link></main>;
  if (!record) return <p role="status" className="p-8">Opening script…</p>;
  const { content: scriptContent, title: documentTitle, storyline: storylineData, targetDuration } = record;
  const parsedSections = record.sections;
  const updateScriptContent = (content: string) => update({ content: cleanDocument(content) });
  const imageData = { ...original.current, scriptId: id || draft, title: documentTitle,
    script: parsedSections, storyline: storylineData, targetDuration };
  function appendVoice(text: string) {
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    updateScriptContent((latest.current?.content || '') + paragraph.outerHTML);
  }
  function download() {
    const json = JSON.stringify({ title: documentTitle, content: scriptContent, storyline: storylineData, targetDuration }, null, 2);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const anchor = document.createElement('a');
    anchor.download = 'scribe-draft.json';
    anchor.href = url;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="min-h-screen bg-[#F8F9FA] flex flex-col">
      <div inert={creating.current}>
        <Header title={documentTitle} onTitleChange={title => update({ title })}
          isListening={isListening} setIsListening={setIsListening}
          scriptId={id || ''} onScriptUpdate={appendVoice} />
      </div>
      <div className="flex flex-wrap gap-3 justify-end items-center px-5 py-2 bg-white border-b text-sm">
        <p role="status">{labels[status]}</p>
        <button className="underline" onClick={download}>Download copy</button>
        {status !== 'saved' && <button className="px-3 py-1 bg-gray-900 text-white rounded"
          onClick={saveNow} disabled={status === 'saving'}>{id ? 'Save now' : 'Save to workspace'}</button>}
        {status === 'stale' && <button className="underline" onClick={() => {
          if (!confirm('Discard recovered edits and reopen the saved version?')) return;
          sessionStorage.removeItem(key);
          location.reload();
        }}>Use server version</button>}
      </div>
      <div inert={creating.current} className="flex-1 flex relative">
        {/* View Mode Toggle */}
        <div className="absolute top-4 left-4 z-10 flex items-center gap-2">
          <div className="bg-white border border-gray-200 rounded-lg p-1 flex">
            <button
              onClick={() => setViewMode('doc')}
              className={`px-3 py-1.5 rounded-md transition-colors flex items-center gap-2 text-sm ${
                viewMode === 'doc' 
                  ? 'bg-gray-900 text-white' 
                  : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
              </svg>
              Document
            </button>
            <button onClick={() => setViewMode('preview')}
              className={'px-3 py-1.5 rounded-md text-sm ' + (viewMode === 'preview' ? 'bg-gray-900 text-white' : 'text-gray-600')}>
              Preview
            </button>
            <button
              onClick={() => setViewMode('timeline')}
              className={`px-3 py-1.5 rounded-md transition-colors flex items-center gap-2 text-sm ${
                viewMode === 'timeline' 
                  ? 'bg-gray-900 text-white' 
                  : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
              Timeline
            </button>
            <button
              onClick={() => setViewMode('images')}
              className={`px-3 py-1.5 rounded-md transition-colors flex items-center gap-2 text-sm ${
                viewMode === 'images' 
                  ? 'bg-gray-900 text-white' 
                  : 'text-gray-600 hover:bg-gray-100'
              }`}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
              </svg>
              Images
            </button>
          </div>
          
          {viewMode === 'doc' && storylineData && (
            <button
              onClick={() => setShowStoryline(!showStoryline)}
              className="px-3 py-1.5 bg-white border border-gray-200 rounded-md hover:bg-gray-50 transition-colors flex items-center gap-2 text-sm"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
              </svg>
              {showStoryline ? 'Hide' : 'Show'} Storyline
            </button>
          )}
        </div>

        {viewMode === 'doc' ? (
          <main className={`flex-1 flex justify-center pt-20 pb-16 ${showStoryline && storylineData ? 'lg:pl-[300px]' : ''}`}>
            <DocumentEditor content={scriptContent} onChange={updateScriptContent} />
          </main>
        ) : viewMode === 'preview' ? (
          <main className="flex-1 pt-24 px-8">
            <FormattedScriptDisplay title={documentTitle} script={parsedSections}
              storyline={storylineData} duration={targetDuration} />
          </main>
        ) : viewMode === 'timeline' ? (
          <main className="flex-1 pt-16">
            <Timeline
              script={scriptContent}
              totalDuration={targetDuration}
            />
          </main>
        ) : (
          <main className="flex-1 pt-16 px-8">
            <ScriptImageGenerator scriptData={imageData} />
          </main>
        )}

        {viewMode === 'doc' && showStoryline && (storylineData || parsedSections.length > 0) && (
          <div className="hidden lg:block absolute left-0 top-20 bottom-0 w-[300px] bg-[#F8F9FA] border-r border-gray-300 overflow-y-auto">
            <div className="p-4 border-b border-gray-300 bg-white">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-medium text-gray-900">Outline</h2>
                <button
                  onClick={() => setShowStoryline(false)}
                  className="p-1 hover:bg-gray-100 rounded"
                >
                  <svg className="w-4 h-4 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>
            <div className="p-4 space-y-3">
              {storylineData?.sections?.map((section, index) => (
                <div key={index} className="cursor-pointer hover:bg-gray-100 rounded p-2 transition-colors">
                  <div className="flex items-start gap-2">
                    <span className="text-sm text-gray-500 mt-0.5">{index + 1}.</span>
                    <div className="flex-1">
                      <h3 className="text-sm font-medium text-gray-900 uppercase">{section.nom}</h3>
                      <p className="text-xs text-gray-600 mt-1">
                        {section.duree_sec && section.duree_sec + 's'}
                      </p>
                      {section.objectifs && section.objectifs.length > 0 && (
                        <ul className="mt-1 space-y-0.5">
                          {section.objectifs.slice(0, 2).map((obj: string, i: number) => (
                            <li key={i} className="text-xs text-gray-600 pl-3 relative">
                              <span className="absolute left-0">•</span>
                              {obj}
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                  </div>
                </div>
              ))}
              
              {/* If no sections but we have parsed sections from script */}
              {(!storylineData?.sections || storylineData?.sections?.length === 0) && parsedSections.length > 0 && (
                <>
                  {parsedSections.map((section, index) => (
                    <div key={index} className="cursor-pointer hover:bg-gray-100 rounded p-2 transition-colors">
                      <div className="flex items-start gap-2">
                        <span className="text-sm text-gray-500 mt-0.5">{index + 1}.</span>
                        <div className="flex-1">
                          <h3 className="text-sm font-medium text-gray-900">
                            {section.timestamp}
                          </h3>
                          <p className="text-xs text-gray-600 mt-1 line-clamp-2">
                            {section.content}
                          </p>
                        </div>
                      </div>
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        )}
        
      </div>
    </div>
  );
}
