'use client';

import { useState, useEffect, useRef } from 'react';
import { Bot, Loader2, X, Lightbulb, AlertCircle } from 'lucide-react';

interface TypingAssistantProps {
  content: string;
  onSuggestion: (suggestion: string) => void;
}

interface Suggestion {
  type: 'grammar' | 'style' | 'idea' | 'continuation';
  text: string;
  reason?: string;
}

function isSuggestion(value: unknown): value is Suggestion {
  if (!value || typeof value !== 'object') return false;
  const item = value as Partial<Suggestion>;
  return typeof item.text === 'string' && item.text.trim().length > 0
    && (item.type === 'grammar' || item.type === 'style' || item.type === 'idea' || item.type === 'continuation')
    && (item.reason === undefined || typeof item.reason === 'string');
}

export default function TypingAssistant({ content, onSuggestion }: TypingAssistantProps) {
  const [status, setStatus] = useState<'idle' | 'analyzing' | 'done' | 'error'>('idle');
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [isMinimized, setIsMinimized] = useState(true);
  const [retry, setRetry] = useState(0);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const focusOnToggle = useRef(false);

  function toggle() {
    focusOnToggle.current = true;
    setIsMinimized(current => !current);
  }

  useEffect(() => {
    if (focusOnToggle.current) {
      toggleButton.current?.focus({ preventScroll: true });
      focusOnToggle.current = false;
    }
  }, [isMinimized]);

  useEffect(() => {
    setSuggestions([]);
    setStatus('idle');
    if (isMinimized || content.trim().length <= 20) return;

    // Each text revision owns both its debounce and its network request.
    const request = new AbortController();
    const timer = setTimeout(async () => {
      setStatus('analyzing');
      try {
        const response = await fetch('/api/ai/analyze-typing', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: content.slice(-200) }),
          signal: request.signal,
        });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (request.signal.aborted) return;
        if (!Array.isArray(data?.suggestions) || data.error) throw new Error();
        const valid = data.suggestions.filter(isSuggestion);
        if (data.suggestions.length && !valid.length) throw new Error();
        setSuggestions(valid);
        setStatus('done');
      } catch {
        if (!request.signal.aborted) setStatus('error');
      }
    }, 1000);

    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [content, isMinimized, retry]);

  if (isMinimized) {
    return (
      <button
        ref={toggleButton}
        type="button"
        aria-label="Enable AI suggestions and share recent text"
        onClick={toggle}
        className="fixed bottom-4 right-4 bg-blue-600 text-white p-3 rounded-full shadow-lg hover:bg-blue-700 transition-colors"
        title="Enable AI suggestions and share recent text"
      >
        <Bot className="w-5 h-5" />
      </button>
    );
  }

  const words = content.trim() ? content.trim().split(/\s+/).length : 0;

  return (
    <div role="region" aria-label="AI Writing Assistant" onKeyDown={event => {
      if (event.key === 'Escape') toggle();
    }} className="fixed bottom-4 right-4 z-20 max-h-[90dvh] w-80 max-w-[calc(100vw-2rem)] overflow-y-auto bg-white rounded-lg shadow-xl border border-gray-200">
      {/* Header */}
      <div className="bg-gradient-to-r from-blue-600 to-purple-600 text-white p-4 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Bot className="w-5 h-5" />
          <h3 className="font-semibold">AI Writing Assistant</h3>
        </div>
        <button
          ref={toggleButton}
          type="button"
          aria-label="Close writing assistant" onClick={toggle}
          className="hover:bg-white/20 p-1 rounded transition-colors"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Content */}
      <div className="p-4 max-h-96 overflow-y-auto">
        {status === 'analyzing' && (
          <div role="status" className="flex items-center gap-2 text-gray-600 mb-3">
            <Loader2 className="w-4 h-4 animate-spin" />
            <span className="text-sm">Analyzing your writing...</span>
          </div>
        )}

        {status === 'error' && (
          <div role="alert" className="py-3 text-sm text-red-800">
            <p>Could not load suggestions. Your text has not changed.</p>
            <button type="button" className="mt-2 rounded px-2 py-1 font-medium underline"
              onClick={() => {
                toggleButton.current?.focus({ preventScroll: true });
                setRetry(current => current + 1);
              }}>
              Retry
            </button>
          </div>
        )}

        {!suggestions.length && (status === 'idle' || status === 'done') && (
          <div role="status" className="text-center py-8 text-gray-600">
            <Bot className="w-12 h-12 mx-auto mb-3 opacity-50" />
            <p className="text-sm">
              {status === 'done' ? 'No suggestions for this text.' : 'Keep typing to get suggestions.'}
            </p>
          </div>
        )}

        {suggestions.map((suggestion, index) => (
          <button
            type="button"
            key={index}
            className="mb-3 w-full rounded-lg bg-gray-50 p-3 text-left transition-colors hover:bg-gray-100 focus-visible:outline-2 focus-visible:outline-blue-600"
            onClick={() => onSuggestion(suggestion.text)}
          >
            <span className="sr-only">Insert suggestion </span>
            <span className="flex items-start gap-2">
              {suggestion.type === 'idea' ? (
                <Lightbulb aria-hidden="true" className="h-4 w-4 shrink-0 text-yellow-600 mt-0.5" />
              ) : suggestion.type === 'grammar' ? (
                <AlertCircle aria-hidden="true" className="h-4 w-4 shrink-0 text-red-600 mt-0.5" />
              ) : (
                <Bot aria-hidden="true" className="h-4 w-4 shrink-0 text-blue-600 mt-0.5" />
              )}
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="block text-sm text-gray-800">{suggestion.text}</span>
                {suggestion.reason && (
                  <span className="block text-xs text-gray-600 mt-1">{suggestion.reason}</span>
                )}
              </span>
            </span>
          </button>
        ))}
      </div>

      {/* Status */}
      <div className="border-t border-gray-200 px-4 py-2 bg-gray-50">
        <p className="text-xs text-gray-600">
          {words
            ? `Monitoring ${words} ${words === 1 ? 'word' : 'words'}`
            : 'Start typing to get suggestions'
          }
        </p>
      </div>
    </div>
  );
}