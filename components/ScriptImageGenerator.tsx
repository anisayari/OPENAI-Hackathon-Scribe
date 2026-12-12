'use client';

import NextImage from 'next/image';
import { useEffect, useMemo, useRef, useState } from 'react';
import { convertToEnhancedScript, type EnhancedScript, type ScriptSection, type ScriptSource } from '../lib/types/enhanced-script';

interface ScriptImageGeneratorProps {
  scriptData: ScriptSource;
  onImagesGenerated?: (updatedScript: EnhancedScript) => void;
}

interface Preview {
  source: object;
  id: ScriptSource['scriptId'];
  sections: ScriptSection[];
}

// The document keeps its sections while switching views. Do not retain images
// after those sections are replaced, or send paid requests again on remount.
const previews = new WeakMap<object, Preview>();

function determineStyleForSection(section: ScriptSection, index: number) {
  const content = section.content.toLowerCase();
  if (index === 0) return 'cinematic';
  if (content.includes('example') || content.includes('real-life')) return 'documentary';
  if (content.includes('imagine') || content.includes('future')) return 'futuristic';
  if (content.includes('personal') || content.includes('emotion')) return 'intimate';
  return 'cinematic';
}

async function generateImage(section: ScriptSection, index: number, signal: AbortSignal) {
  const prompt = section.visualDescription!;
  const style = determineStyleForSection(section, index);
  const response = await fetch('/api/generate-image', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal,
    body: JSON.stringify({ prompt, style, save_to_firestore: true }),
  });
  const result = await response.json().catch(() => null);
  if (!response.ok || result?.success !== true || typeof result.image !== 'string' || !result.image.trim()) {
    throw new Error(typeof result?.error === 'string' && result.error.trim()
      ? result.error : 'The image service did not return an image.');
  }
  return {
    base64: result.image,
    prompt,
    revisedPrompt: result.revised_prompt,
    style,
    generatedAt: new Date().toISOString(),
    firestoreId: result.firestore_id,
  };
}

function sectionErrors(sections: ScriptSection[]) {
  return sections.flatMap((section, index) => section.imageError ? [`Section ${index + 1}: ${section.imageError}`] : []);
}

export default function ScriptImageGenerator({ scriptData, onImagesGenerated }: ScriptImageGeneratorProps) {
  const original = useMemo(() => convertToEnhancedScript(scriptData), [scriptData]);
  const source = Array.isArray(scriptData.script) ? scriptData.script : scriptData;
  const id = scriptData.scriptId;
  const [preview, setPreview] = useState(() => previews.get(source));
  const [currentSection, setCurrentSection] = useState<number | null>(null);
  const active = useRef<AbortController | null>(null);

  useEffect(() => {
    setPreview(previews.get(source));
    setCurrentSection(null);
    return () => {
      active.current?.abort();
      active.current = null;
    };
  }, [source, id]);

  const sections = preview?.source === source && preview.id === id ? preview.sections : original.script;
  const eligible = sections.flatMap((section, index) => section.visualDescription ? [index] : []);
  const completed = eligible.filter(index => sections[index].generatedImage);
  const remaining = eligible.filter(index => !sections[index].generatedImage);
  const keyFrames = eligible.filter((index, position) =>
    (position % 3 === 0 || position === eligible.length - 1) && !sections[index].generatedImage);
  const errors = sectionErrors(sections);
  const progress = eligible.length ? completed.length / eligible.length * 100 : 0;
  const busy = currentSection !== null;

  async function generate(indices: number[]) {
    if (active.current || !indices.length) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    const startedAt = new Date().toISOString();
    let updated = sections;
    try {
      for (const index of indices) {
        if (signal.aborted) return;
        setCurrentSection(index);
        let section: ScriptSection;
        try {
          const generatedImage = await generateImage(updated[index], index, signal);
          section = { ...updated[index], generatedImage, imageStatus: 'completed', imageError: undefined };
        } catch (error) {
          const imageError = error instanceof Error && error.message ? error.message : 'Image generation failed.';
          section = { ...updated[index], imageStatus: 'error', imageError };
        }
        if (signal.aborted) return;
        updated = updated.map((current, position) => position === index ? section : current);
        const snapshot = { source, id, sections: updated };
        previews.set(source, snapshot);
        setPreview(snapshot);
        // Stop on the first failure. A retry only requests missing sections.
        if (section.imageError) break;
        if (index !== indices.at(-1)) {
          await new Promise(resolve => setTimeout(resolve, 2000));
        }
      }
      const completedImages = updated.filter(section => section.generatedImage).length;
      const complete = completedImages === eligible.length;
      onImagesGenerated?.({
        ...original,
        script: updated,
        imageGeneration: {
          startedAt,
          status: complete ? 'completed' : 'partial',
          completedAt: complete ? new Date().toISOString() : undefined,
          totalImages: eligible.length,
          completedImages,
          errors: sectionErrors(updated),
        },
      });
    } finally {
      if (active.current === controller) {
        active.current = null;
        setCurrentSection(null);
      }
    }
  }

  function downloadAllImages() {
    for (const index of completed) {
      const link = document.createElement('a');
      link.href = `data:image/png;base64,${sections[index].generatedImage?.base64}`;
      link.download = `script-section-${index + 1}.png`;
      document.body.appendChild(link);
      link.click();
      link.remove();
    }
  }

  return (
    <div className="min-w-0 rounded-lg bg-white p-3 shadow-lg [overflow-wrap:anywhere] sm:p-6">
      <h3 className="mb-2 text-xl font-semibold text-gray-900">AI Image Generation</h3>
      {!eligible.length ? (
        <p role="status" className="text-gray-700">Add text to your script before generating images.</p>
      ) : (
        <>
          <p className="mb-4 text-gray-700">
            Each image request may incur a charge. Only missing images are requested.
            Download your images before editing or closing the document.
          </p>
          <div className="mb-4 rounded-lg bg-gray-50 p-3">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-1 text-sm text-gray-700">
              <span className="font-medium">Generation Progress</span>
              <span>{completed.length} / {eligible.length} images</span>
            </div>
            <div role="progressbar" aria-label="Generated images" aria-valuenow={completed.length}
              aria-valuemax={eligible.length} className="h-2 w-full rounded-full bg-gray-200">
              <div className="h-2 rounded-full bg-blue-600 transition-all" style={{ width: `${progress}%` }} />
            </div>
          </div>
          {busy && <p role="status" className="mb-3 text-gray-700">Generating section {currentSection + 1}…</p>}
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:flex-wrap">
            <button type="button" onClick={() => generate(remaining)} disabled={busy || !remaining.length}
              className="rounded-lg bg-blue-600 px-4 py-2 font-medium text-white hover:bg-blue-700 disabled:opacity-50">
              {completed.length ? 'Generate Missing Images' : 'Generate All Images'} ({remaining.length})
            </button>
            <button type="button" onClick={() => generate(keyFrames)} disabled={busy || !keyFrames.length}
              className="rounded-lg bg-gray-200 px-4 py-2 text-gray-800 hover:bg-gray-300 disabled:opacity-50">
              Generate Key Frames Only ({keyFrames.length})
            </button>
            {completed.length > 0 && (
              <button type="button" onClick={downloadAllImages}
                className="rounded-lg bg-gray-900 px-4 py-2 text-white hover:bg-gray-800">
                Download All
              </button>
            )}
          </div>
          {errors.length > 0 && (
            <div role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">
              <h4 className="mb-2 font-medium">Generation paused. Retry to request missing images.</h4>
              <ul className="list-inside list-disc text-sm">
                {errors.map(error => <li key={error}>{error}</li>)}
              </ul>
            </div>
          )}
          {completed.length > 0 && (
            <div className="grid min-w-0 grid-cols-1 gap-4 md:grid-cols-2">
              {completed.map(index => {
                const section = sections[index];
                const image = section.generatedImage!;
                return (
                  <figure key={index} className="min-w-0 overflow-hidden rounded-lg border border-gray-200">
                    <NextImage unoptimized width={1024} height={1024} referrerPolicy="no-referrer"
                      src={`data:image/png;base64,${image.base64}`} alt={image.prompt}
                      className="h-auto w-full" />
                    <figcaption className="bg-gray-50 p-3 text-sm text-gray-700">
                      <p className="font-medium">{section.section || `Section ${index + 1}`}
                        {section.timestamp && section.timestamp !== section.section ? ` · ${section.timestamp}` : ''}
                      </p>
                      <p className="line-clamp-2">{section.content}</p>
                      <p className="mt-1 text-xs text-gray-600">Style: {image.style}</p>
                    </figcaption>
                  </figure>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
}
