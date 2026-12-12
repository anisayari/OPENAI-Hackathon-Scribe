'use client';

import NextImage from 'next/image';
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { Search, Image as ImageIcon, X, Loader2 } from 'lucide-react';

interface ImageResult {
  url: string;
  preview_url: string;
  source: string;
  license: string;
  title: string;
}

interface ImageSearchProps {
  onOpen?: () => void;
  onImageSelect?: (imageUrl: string) => void;
  sessionId?: string;
}

type SearchState =
  | { status: 'idle' | 'loading' }
  | { status: 'error'; message: string }
  | { status: 'ready'; images: ImageResult[] };

function isImageUrl(value: unknown): value is string {
  if (typeof value !== 'string' || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.protocol === 'https:' && !url.username && !url.password;
}

function isImage(value: unknown): value is ImageResult {
  if (!value || typeof value !== 'object') return false;
  const image = value as Partial<ImageResult>;
  return isImageUrl(image.url) && isImageUrl(image.preview_url)
    && typeof image.title === 'string' && typeof image.source === 'string'
    && typeof image.license === 'string';
}

export default function ImageSearch({ onOpen, onImageSelect, sessionId }: ImageSearchProps) {
  const id = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [query, setQuery] = useState('');
  const [allowPaid, setAllowPaid] = useState(false);
  const [search, setSearch] = useState<SearchState>({ status: 'idle' });
  const loading = search.status === 'loading';

  useEffect(() => () => {
    pending.current?.abort();
    pending.current = null;
  }, []);

  function resetSearch() {
    pending.current?.abort();
    pending.current = null;
    setSearch({ status: 'idle' });
  }

  function openDialog() {
    if (!dialog.current || dialog.current.open) return;
    onOpen?.();
    dialog.current.showModal();
    input.current?.focus();
  }

  function closeDialog() {
    resetSearch();
    setAllowPaid(false);
    dialog.current?.close();
    trigger.current?.focus({ preventScroll: true });
  }

  async function searchImages(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!query.trim() || pending.current) return;

    const controller = new AbortController();
    pending.current = controller;
    setSearch({ status: 'loading' });
    const timer = window.setTimeout(() => {
      if (pending.current !== controller) return;
      resetSearch();
      setSearch({ status: 'error', message: 'Search timed out. Please try again.' });
    }, allowPaid ? 90000 : 15000);
    controller.signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });

    try {
      const response = await fetch('/api/ai/search-images', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          query: query.trim(),
          count: 12,
          budget: allowPaid ? 'mixed' : 'free',
          generateIfNeeded: allowPaid,
          sessionId,
        }),
      });

      if (pending.current !== controller) return;
      if (response.status === 503 && !allowPaid) {
        setSearch({ status: 'error', message: 'Pexels is unavailable. Please try again later.' });
        return;
      }
      if (!response.ok) throw new Error('Image search unavailable');
      const data = await response.json();
      if (!Array.isArray(data?.images)) throw new Error('Invalid image search response');
      const images: ImageResult[] = data.images.filter(isImage);
      if (data.images.length && !images.length) throw new Error('No usable images');
      if (pending.current === controller) setSearch({ status: 'ready', images });
    } catch {
      if (pending.current === controller) {
        setSearch({ status: 'error', message: 'Could not load images. Check your connection and try again.' });
      }
    } finally {
      window.clearTimeout(timer);
      if (pending.current === controller) pending.current = null;
    }
  }

  return (
    <>
      <button
        ref={trigger}
        type="button"
        onClick={openDialog}
        aria-haspopup="dialog"
        aria-controls={id}
        title="Search images"
        className="flex items-center gap-1.5 rounded-md px-2 py-2 text-sm text-gray-700 hover:bg-gray-100"
      >
        <ImageIcon aria-hidden="true" className="size-4" />
        Search images
      </button>

      <dialog
        ref={dialog}
        id={id}
        aria-labelledby={id + '-title'}
        onCancel={event => {
          event.preventDefault();
          closeDialog();
        }}
        className="m-auto max-h-[calc(100dvh-1.5rem)] w-[calc(100%-1.5rem)] max-w-3xl overflow-y-auto rounded-xl border-0 bg-white p-0 text-gray-900 shadow-xl backdrop:bg-gray-950/45"
      >
        <form onSubmit={searchImages} className="space-y-3 border-b border-gray-200 p-4 sm:p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 id={id + '-title'} className="text-lg font-semibold">Search images</h2>
            <button type="button" aria-label="Close image search" onClick={closeDialog}
              className="rounded-md p-2 text-gray-700 hover:bg-gray-100">
              <X aria-hidden="true" className="size-5" />
            </button>
          </div>
          <div className="flex gap-2">
            <input
              ref={input}
              type="text"
              aria-label="Image keywords"
              placeholder="Image keywords"
              value={query}
              onChange={event => {
                setQuery(event.target.value);
                resetSearch();
              }}
              className="min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2 text-base focus:border-blue-600 focus:ring-2 focus:ring-blue-200"
            />
            {loading ? (
              <button type="button" onClick={event => {
                // React reuses this button for submit after cancellation.
                event.preventDefault();
                resetSearch();
              }} className="rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium hover:bg-gray-50">
                Cancel
              </button>
            ) : (
              <button type="submit" disabled={!query.trim()}
                className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-sm font-medium text-white hover:bg-blue-700 disabled:opacity-50">
                <Search aria-hidden="true" className="size-4" />
                Search
              </button>
            )}
          </div>
          <p className="text-sm text-gray-600">Search Pexels for free.</p>
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 accent-blue-600"
              checked={allowPaid}
              onChange={event => {
                setAllowPaid(event.target.checked);
                resetSearch();
              }}
            />
            <span>
              <span className="font-medium">Allow paid search and generation</span>
              <span className="block text-gray-600">DataForSEO and DALL·E may incur charges if there are too few results.</span>
            </span>
          </label>
        </form>

        <div role="status" className="text-sm text-gray-600">
          {loading && (
            <p className="flex items-center gap-2 p-4">
              <Loader2 aria-hidden="true" className="size-4 motion-safe:animate-spin" />
              Searching for images…
            </p>
          )}
          {search.status === 'ready' && (
            <p className="p-4">{search.images.length
              ? `${search.images.length} ${search.images.length === 1 ? 'image' : 'images'} found. Choose one to insert.`
              : 'No images found. Try different keywords.'}</p>
          )}
        </div>
        {search.status === 'error' && <p role="alert" className="p-4 text-sm text-red-700">{search.message}</p>}
        {search.status === 'ready' && search.images.length > 0 && (
          <div className="grid gap-4 px-4 pb-4 min-[400px]:grid-cols-2 md:grid-cols-3">
            {search.images.map((image, index) => (
              <button
                type="button"
                key={image.url + index}
                className="group min-w-0 rounded-lg text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-blue-600"
                onClick={() => {
                  closeDialog();
                  onImageSelect?.(image.url);
                }}
              >
                <NextImage unoptimized width={320} height={192} referrerPolicy="no-referrer"
                  src={image.preview_url} alt=""
                  className="aspect-[5/3] w-full rounded-lg object-cover group-hover:opacity-90" />
                <span className="mt-2 block truncate text-sm font-medium group-hover:underline">
                  <span className="sr-only">Insert image {index + 1} </span>
                  {image.title || query.trim()}
                </span>
                <span className="block truncate text-xs text-gray-600">{image.source} · {image.license}</span>
              </button>
            ))}
          </div>
        )}
      </dialog>
    </>
  );
}
