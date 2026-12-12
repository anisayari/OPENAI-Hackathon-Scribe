'use client';

import Link from 'next/link';
import { Suspense, useMemo, useState, useEffect, useRef } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  FirestoreSync, clearDraftOnSave, hasConflict, isOfflineDraft, pendingDraft, reconnectedState, recoveredState,
  stageDraft, type Changes, type DraftState,
} from '@/lib/firestore-sync';
import { cleanDocument, openDocument, sectionsFromEditor } from '@/lib/script-document';
import { creationPayload, documentCopy } from '@/lib/script-copy';
import { isProject, projectUrl, validId, type Project } from '@/lib/project-stream';
import DocumentEditor from '@/components/DocumentEditor';
import FormattedScriptDisplay from '@/components/FormattedScriptDisplay';
import Header from '@/components/Header';
import Timeline from '@/components/Timeline';
import ScriptImageGenerator from '@/components/ScriptImageGenerator';

type Manuscript = ReturnType<typeof openDocument>;
const labels: Record<DraftState, string> = {
  pending: 'Changes pending',
  saving: 'Saving…',
  saved: 'Saved',
  failed: 'Save failed. Keep this tab open and retry.',
  local: 'Draft in this tab only',
  offline: 'Recovered title and text in this tab. Check the server before saving.',
  'offline-unavailable': 'Server and browser storage unavailable. Download your edits before leaving.',
  recovered: 'Server version checked. Save your recovered edits when ready.',
  stale: 'Recovered edits. The server copy has changed. Check both versions before saving.',
  'stale-unavailable': 'The server copy has changed and browser storage is unavailable. Download your edits before leaving.',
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
  const [serverCopy, setServerCopy] = useState<Project | null>(null);
  const [compareError, setCompareError] = useState('');
  const version = useRef<Project>({});
  const [status, setStatus] = useState<DraftState>('saved');
  const [isListening, setIsListening] = useState(false);
  const [showStoryline, setShowStoryline] = useState(true);
  const [viewMode, setViewMode] = useState<'doc' | 'timeline' | 'images' | 'preview'>('doc');
  const latest = useRef<Manuscript | null>(null);
  const original = useRef<Project>({});
  const active = useRef(false);
  const canFlush = useRef(false);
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
      const saved = id ? await FirestoreSync.loadForEditing(id, controller.signal) : null;
      if (controller.signal.aborted) return;
      let recovery: unknown;
      try {
        recovery = JSON.parse(sessionStorage.getItem(key) || 'null');
      } catch {
        if (!saved) throw new Error();
      }
      const recovered = id ? pendingDraft(recovery) : isProject(recovery) ? recovery : null;
      if (!saved && !recovered) throw new Error();
      original.current = saved ?? recovered ?? {};
      if (saved) {
        version.current = { revision: saved.revision, updatedAt: saved.updatedAt };
        if (recovered) setServerCopy(saved);
      } else if (id && recovered) {
        version.current = {
          revision: recovered.revision, updatedAt: recovered.updatedAt, conflict: recovered.conflict,
        };
        setStatus('offline');
        setCompareError('Could not load the server copy.');
      }
      const source = { ...saved, ...recovered };
      const content = openDocument(source);
      latest.current = content;
      setRecord(content);
      if (!id) setStatus('local');
      else if (saved && recovered) setStatus(recoveredState(saved, recovered));
    }
    initialize().catch(() => {
      if (!controller.signal.aborted) setProblem('This script could not be opened. Check your connection or open the draft in its original tab.');
    });
    function flush() { if (id && canFlush.current) void FirestoreSync.flush(id); }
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

  useEffect(() => {
    if (!['unavailable', 'stale-unavailable', 'offline-unavailable', 'failed', 'saving', 'pending'].includes(status)) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [status]);

  const conflict = hasConflict(status);
  const offline = isOfflineDraft(status);
  useEffect(() => {
    if ((!conflict && !offline) || !id || serverCopy || compareError) return;
    const controller = new AbortController();
    FirestoreSync.loadForEditing(id, controller.signal).then(saved => {
      if (controller.signal.aborted) return;
      if (!saved) return setCompareError('Could not load the server copy.');
      setServerCopy(saved);
      if (!offline || !latest.current) return;

      // A retry is a read, not consent to overwrite. Restore server-only
      // metadata but keep even keystrokes made while this request was running.
      const prior = version.current;
      const { storyline, targetDuration } = openDocument(saved);
      original.current = saved;
      latest.current = { ...latest.current, storyline, targetDuration };
      setRecord(latest.current);
      version.current = { revision: saved.revision, updatedAt: saved.updatedAt };
      setStatus(state => reconnectedState(saved, prior, state === 'offline-unavailable'));
    });
    return () => controller.abort();
  }, [conflict, offline, id, serverCopy, compareError]);

  function update(patch: Changes) {
    if (!latest.current || creating.current) return;
    const updated = { ...latest.current, ...patch };
    if (patch.content !== undefined) updated.sections = sectionsFromEditor(patch.content);
    latest.current = updated;
    setRecord(updated);
    const snapshot = { title: updated.title, content: updated.content };
    const storage = id ? version.current : original.current;
    stageDraft(id, key, storage, snapshot, status, state => {
      if (!active.current) return;
      canFlush.current = !isOfflineDraft(state) && !hasConflict(state);
      if (hasConflict(state) && !conflict) {
        setServerCopy(null);
        setCompareError('');
      }
      setStatus(state);
    });
  }

  async function saveNow() {
    const current = latest.current;
    if (!current || creating.current || offline) return;
    const clearBackup = clearDraftOnSave(key);
    if (id) {
      if (conflict) {
        if (!serverCopy || !confirm('Overwrite the server copy with your recovered edits?')) return;
        // A second concurrent update, even after confirmation, must be reviewed.
        version.current = { revision: serverCopy.revision, updatedAt: serverCopy.updatedAt };
      }
      canFlush.current = true;
      setStatus('saving');
      let rejected = false;
      const ok = await FirestoreSync.updateScript(id,
        { title: current.title, content: current.content }, version.current, state => {
          if (state === 'stale' && active.current) {
            rejected = true;
            canFlush.current = false;
            setCompareError('');
            setServerCopy(null);
            setStatus('stale');
          }
        });
      if (!active.current || rejected || latest.current !== current) return;
      if (!ok) return setStatus('failed');
      clearBackup();
      setServerCopy(null);
      setStatus('saved');
      return;
    }
    creating.current = true;
    setStatus('saving');
    const savedId = await FirestoreSync.saveScript(creationPayload(current));
    if (!savedId) {
      creating.current = false;
      setStatus('failed');
      return;
    }
    clearBackup();
    if (active.current) router.replace('/doc?id=' + savedId);
  }

  const imageData = useMemo(() => record ? {
    ...original.current, scriptId: id || draft, title: record.title,
    script: record.sections, storyline: record.storyline, targetDuration: record.targetDuration,
  } : null, [id, draft, record]);

  if (problem) return <main className="p-8"><p role="alert">{problem}</p><Link href="/">Back to scripts</Link></main>;
  if (!record || !imageData) return <p role="status" className="p-8">Opening script…</p>;
  const { content: scriptContent, title: documentTitle, storyline: storylineData, targetDuration } = record;
  const parsedSections = record.sections;
  const hasStoryline = viewMode === 'doc' && Boolean(storylineData || parsedSections.length);
  const showPanel = hasStoryline && showStoryline;
  const updateScriptContent = (content: string) => update({ content: cleanDocument(content) });
  function appendVoice(text: string) {
    const paragraph = document.createElement('p');
    paragraph.textContent = text;
    updateScriptContent((latest.current?.content || '') + paragraph.outerHTML);
  }
  function download() {
    if (!record) return;
    const source = original.current;
    const textOnly = !id && !record.storyline && !('targetDuration' in source) && !('fullData' in source);
    const json = JSON.stringify(documentCopy(record, offline || textOnly), null, 2);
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
      <section aria-label="Document status"
        className={`border-b px-4 py-3 text-sm ${conflict ? 'border-amber-200 bg-amber-50' : 'border-gray-200 bg-white'}`}>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <p role="status" className="mr-auto max-w-prose">
            {!id && status === 'failed' ? 'Save not confirmed. Check the workspace before retrying.' : labels[status]}
          </p>
          <button className="py-1 underline underline-offset-2" onClick={download}>Download copy</button>
          {offline && !compareError && <p role="status">Checking the server copy…</p>}
          {!offline && status !== 'saved' && <button className="rounded bg-gray-900 px-3 py-2 text-white disabled:opacity-50"
            onClick={saveNow} disabled={status === 'saving' || (conflict && !serverCopy)}>
            {id ? 'Save now' : 'Save to workspace'}
          </button>}
          {conflict && <button className="py-1 underline underline-offset-2" onClick={() => {
            if (!confirm('Discard recovered edits and reopen the saved version?')) return;
            try {
              sessionStorage.removeItem(key);
              location.reload();
            } catch {
              setCompareError('Browser storage is unavailable. Download your edits before leaving.');
            }
          }}>Use server version</button>}
        </div>
        {(conflict || offline) && compareError && (
          <p role="alert" className="mt-2">
            {compareError}{' '}
            {!serverCopy && <button className="underline" onClick={() => setCompareError('')}>Retry</button>}
          </p>
        )}
        {conflict && serverCopy && <ServerVersion project={serverCopy} />}
      </section>
      <div inert={creating.current} className="relative flex min-w-0 flex-1 flex-col">
        {/* View Mode Toggle */}
        <div className={`relative z-10 flex flex-wrap items-center gap-2 px-3 py-4 sm:px-5 ${showPanel ? 'lg:ml-[300px]' : ''}`}>
          <div role="group" aria-label="Script view" className="grid w-full grid-cols-2 rounded-lg border border-gray-200 bg-white p-1 min-[450px]:flex min-[450px]:w-auto">
            <button
              aria-pressed={viewMode === 'doc'} onClick={() => setViewMode('doc')}
              className={`px-3 py-2 rounded-md transition-colors flex justify-center items-center gap-2 text-sm ${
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
            <button aria-pressed={viewMode === 'preview'} onClick={() => setViewMode('preview')}
              className={'px-3 py-1.5 rounded-md text-sm ' + (viewMode === 'preview' ? 'bg-gray-900 text-white' : 'text-gray-600')}>
              Preview
            </button>
            <button
              aria-pressed={viewMode === 'timeline'} onClick={() => setViewMode('timeline')}
              className={`px-3 py-2 rounded-md transition-colors flex justify-center items-center gap-2 text-sm ${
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
              aria-pressed={viewMode === 'images'} onClick={() => setViewMode('images')}
              className={`px-3 py-2 rounded-md transition-colors flex justify-center items-center gap-2 text-sm ${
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
          
          {hasStoryline && (
            <button
              onClick={() => setShowStoryline(!showStoryline)}
              aria-expanded={showStoryline} className="hidden items-center gap-2 rounded-md border border-gray-200 bg-white px-3 py-1.5 text-sm transition-colors hover:bg-gray-50 lg:flex"
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
              </svg>
              {showStoryline ? 'Hide' : 'Show'} Storyline
            </button>
          )}
        </div>

        {viewMode === 'doc' ? (
          <main className={`min-w-0 flex-1 flex justify-center px-3 pb-16 sm:px-5 ${showPanel ? 'lg:pl-[300px]' : ''}`}>
            <DocumentEditor content={scriptContent} onChange={updateScriptContent} />
          </main>
        ) : viewMode === 'preview' ? (
          <main className="min-w-0 flex-1 px-3 sm:px-8 [overflow-wrap:anywhere]">
            <FormattedScriptDisplay title={documentTitle} script={parsedSections}
              storyline={storylineData} duration={targetDuration} />
          </main>
        ) : viewMode === 'timeline' ? (
          <main className="min-w-0 flex-1">
            <Timeline
              sections={parsedSections}
              totalDuration={targetDuration}
            />
          </main>
        ) : (
          <main className="min-w-0 flex-1 px-3 sm:px-8 [overflow-wrap:anywhere]">
            <ScriptImageGenerator scriptData={imageData} />
          </main>
        )}

        {showPanel && (
          <div className="hidden lg:block absolute left-0 top-0 bottom-0 w-[300px] bg-[#F8F9FA] border-r border-gray-300 overflow-y-auto">
            <div className="p-4 border-b border-gray-300 bg-white">
              <div className="flex items-center justify-between">
                <h2 className="text-base font-medium text-gray-900">Outline</h2>
                <button
                  aria-label="Hide storyline" onClick={() => setShowStoryline(false)}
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
                <div key={index} className="min-w-0 rounded p-2 [overflow-wrap:anywhere]">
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
                    <div key={index} className="min-w-0 rounded p-2 [overflow-wrap:anywhere]">
                      <div className="flex items-start gap-2">
                        <span className="text-sm text-gray-500 mt-0.5">{index + 1}.</span>
                        <div className="flex-1">
                          <h3 className="text-sm font-medium text-gray-900">
                            {[section.timestamp, section.section].filter(Boolean).join(' · ')}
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

function ServerVersion({ project }: { project: Project }) {
  // Conflicts only render in the browser after the script has loaded.
  const current = useMemo(() => openDocument(project), [project]);
  const lines = current.sections;
  return (
    <details className="mt-2">
      <summary className="cursor-pointer font-medium">Compare with server version</summary>
      <div className="mt-2 max-h-56 overflow-y-auto rounded-lg border border-amber-200 bg-white p-3 [overflow-wrap:anywhere]">
        <h2 className="font-semibold">{current.title}</h2>
        {lines.map((section, index) => (
          <section key={index} className="mt-3">
            <h3 className="font-medium">{[section.timestamp, section.section].filter(Boolean).join(' · ')}</h3>
            <p className="mt-1 whitespace-pre-wrap">{section.content}</p>
          </section>
        ))}
        {!lines.length && <p>No text in the server version.</p>}
      </div>
    </details>
  );
}
