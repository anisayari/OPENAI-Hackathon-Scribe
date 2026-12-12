'use client';

import { useEffect, useRef, useState, useCallback } from 'react';
import { cleanDocument } from '@/lib/script-document';
import SelectionMenu from './SelectionMenu';
import TypingAssistant from './TypingAssistant';
import ImageSearch from './ImageSearch';

interface DocumentEditorProps {
  content: string;
  onChange: (content: string) => void;
}

export default function DocumentEditor({ content, onChange }: DocumentEditorProps) {
  const editorRef = useRef<HTMLDivElement>(null);
  const actionRequest = useRef<AbortController | null>(null);
  const [actionStatus, setActionStatus] = useState('');
  useEffect(() => () => { actionRequest.current?.abort(); }, []);
  const savedRange = useRef<Range | null>(null);
  const [isFocused, setIsFocused] = useState(false);
  const [selectedText, setSelectedText] = useState('');
  const [selectionPosition, setSelectionPosition] = useState<{ x: number; y: number } | null>(null);
  const [showSelectionMenu, setShowSelectionMenu] = useState(false);

  useEffect(() => {
    if (editorRef.current && editorRef.current.innerHTML !== content) {
      editorRef.current.innerHTML = cleanDocument(content) || '<p><br></p>';
    }
  }, [content]);

  function rememberSelection() {
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (range && editorRef.current?.contains(range.commonAncestorContainer)) {
      savedRange.current = range.cloneRange();
    }
  }

  function restoreSelection() {
    const editor = editorRef.current;
    const selection = window.getSelection();
    if (!editor || !selection) return null;
    let range = savedRange.current;
    if (!range || !editor.contains(range.commonAncestorContainer)) {
      range = document.createRange();
      range.selectNodeContents(editor);
      range.collapse(false);
    }
    editor.focus({ preventScroll: true });
    selection.removeAllRanges();
    selection.addRange(range);
    return range;
  }

  const handleInput = () => {
    if (editorRef.current) {
      setShowSelectionMenu(false);
      rememberSelection();
      onChange(editorRef.current.innerHTML);
    }
  };

  const handleSelection = useCallback(() => {
    rememberSelection();
    const selection = window.getSelection();
    if (selection?.rangeCount && selection.toString().trim() &&
        editorRef.current?.contains(selection.getRangeAt(0).commonAncestorContainer)) {
      const text = selection.toString();
      setSelectedText(text);
      
      // Get selection position
      const range = selection.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      setSelectionPosition({
        x: rect.left + rect.width / 2,
        y: rect.bottom + 5
      });
      setShowSelectionMenu(true);
    } else {
      setSelectedText('');
      setShowSelectionMenu(false);
    }
  }, []);

  const handleSelectionAction = async (action: string, text: string) => {
    setShowSelectionMenu(false);

    if (action === 'research') {
      window.open(`https://www.google.com/search?q=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
      return;
    }

    const editor = editorRef.current;
    const selection = window.getSelection();
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    if (!range || !editor || !editor.contains(range.commonAncestorContainer) || range.toString() !== text) {
      setActionStatus('Your selection changed. Select the passage and try again.');
      return;
    }
    // A user may move to another occurrence of the very same words while
    // the provider is working. Compare both endpoints, not just the text.
    const expected = range.cloneRange();
    actionRequest.current?.abort();
    const request = new AbortController();
    actionRequest.current = request;
    setActionStatus('Editing selection…');
    try {
      const response = await fetch('/api/ai/selection-action', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, action }),
        signal: request.signal,
      });
      const result = await response.json().catch(() => null);
      if (request.signal.aborted) return;
      if (!response.ok || typeof result?.newText !== 'string' || !result.newText.trim()) {
        setActionStatus(typeof result?.error === 'string' ? result.error : 'The writing assistant is unavailable.');
        return;
      }
      const current = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (!current || !editor.contains(current.commonAncestorContainer) || current.toString() !== text ||
          expected.compareBoundaryPoints(Range.START_TO_START, current) !== 0 ||
          expected.compareBoundaryPoints(Range.END_TO_END, current) !== 0) {
        setActionStatus('Your selection changed. Select the passage and try again.');
        return;
      }
      // insertText preserves Undo and treats provider output as plain text.
      if (!document.execCommand('insertText', false, result.newText)) {
        setActionStatus('Could not replace the selection. Please try again.');
        return;
      }
      setActionStatus('Selection updated.');
    } catch {
      if (!request.signal.aborted) setActionStatus('The writing assistant is unavailable.');
    } finally {
      if (actionRequest.current === request) actionRequest.current = null;
    }
  };

  const handleAISuggestion = (suggestion: string) => {
    const range = restoreSelection();
    if (!range) return;
    range.deleteContents();
    range.insertNode(document.createTextNode(suggestion));
    range.collapse(false);
    handleInput();
  };

  const handleImageInsert = (imageUrl: string) => {
    if (!URL.canParse(imageUrl)) return;
    const url = new URL(imageUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return;
    const range = restoreSelection();
    if (!range) return;
    const image = document.createElement('img');
    image.referrerPolicy = 'no-referrer';
    image.loading = 'lazy';
    image.alt = '';
    image.src = url.href;
    range.insertNode(image);
    range.setStartAfter(image);
    range.collapse(true);
    handleInput();
  };

  const formatText = (command: string, value?: string) => {
    if (!restoreSelection()) return;
    document.execCommand(command, false, value);
    handleInput();
  };

  return (
    <div className="w-full min-w-0 max-w-[816px]">
      {/* Formatting Toolbar */}
      <div role="group" aria-label="Text formatting"
        className="sticky top-0 z-10 flex flex-wrap items-center gap-0.5 rounded-t-lg border border-gray-200 bg-white px-1 py-1 sm:gap-1 sm:px-2"
        onMouseDown={event => {
          // Keep the text selection while a formatting control is pressed.
          if ((event.target as Element).closest('button') && !(event.target as Element).closest('dialog')) {
            event.preventDefault();
          }
        }}>
        <button
          onClick={() => formatText('bold')}
          className="p-2 hover:bg-gray-100 rounded text-gray-700"
          title="Bold"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 4h8a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"/>
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M6 12h10a4 4 0 0 1 4 4 4 4 0 0 1-4 4H6z"/>
          </svg>
        </button>
        
        <button
          onClick={() => formatText('italic')}
          className="p-2 hover:bg-gray-100 rounded text-gray-700"
          title="Italic"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 4h4M14 20H8M15 4L9 20"/>
          </svg>
        </button>
        
        <button
          onClick={() => formatText('underline')}
          className="p-2 hover:bg-gray-100 rounded text-gray-700"
          title="Underline"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 4v7a5 5 0 0 0 10 0V4M5 21h14"/>
          </svg>
        </button>
        
        <div className="w-px h-6 bg-gray-300 mx-1" />
        
        <button
          onClick={() => formatText('formatBlock', '<h1>')}
          className="p-2 hover:bg-gray-100 rounded text-gray-700"
          title="Heading 1"
        >
          <span className="text-sm font-bold">H1</span>
        </button>
        
        <button
          onClick={() => formatText('formatBlock', '<h2>')}
          className="p-2 hover:bg-gray-100 rounded text-gray-700"
          title="Heading 2"
        >
          <span className="text-sm font-bold">H2</span>
        </button>
        
        <button
          onClick={() => formatText('formatBlock', '<p>')}
          className="p-2 hover:bg-gray-100 rounded text-gray-700"
          title="Normal text"
        >
          <span className="text-sm">¶</span>
        </button>
        
        <div className="w-px h-6 bg-gray-300 mx-1" />
        
        <button
          onClick={() => formatText('insertUnorderedList')}
          className="p-2 hover:bg-gray-100 rounded text-gray-700"
          title="Bullet list"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/>
          </svg>
        </button>
        
        <button
          onClick={() => formatText('insertOrderedList')}
          className="p-2 hover:bg-gray-100 rounded text-gray-700"
          title="Numbered list"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 6h13M7 12h13m-13 6h13M4 6h.01M4 12h.01M4 18h.01"/>
          </svg>
        </button>
        
        <div className="w-px h-6 bg-gray-300 mx-1" />
        
        <ImageSearch onOpen={rememberSelection} onImageSelect={handleImageInsert} />
      </div>

      {actionStatus && (
        <div className="flex items-center justify-between gap-2 border-x border-gray-200 bg-blue-50 px-3 py-2 text-sm text-gray-800">
          <span role="status">{actionStatus}</span>
          <button type="button" className="rounded px-2 py-1 underline" onClick={() => {
            actionRequest.current?.abort();
            actionRequest.current = null;
            setActionStatus('');
          }}>{actionRequest.current ? 'Cancel' : 'Dismiss'}</button>
        </div>
      )}
      {/* Document Editor */}
      <div 
        className="bg-white border border-t-0 border-gray-200 rounded-b-lg min-h-[65dvh] md:min-h-[842px] focus:outline-none"
        style={{
          boxShadow: isFocused ? '0 0 0 2px rgba(59, 130, 246, 0.1)' : 'none',
        }}
      >
        <div
          ref={editorRef}
          contentEditable
          role="textbox"
          aria-label="Script content"
          aria-multiline="true"
          className="min-h-[65dvh] max-w-none px-4 py-6 [overflow-wrap:anywhere] focus:outline-none sm:px-12 md:min-h-[842px] md:px-20 md:py-16 [&_img]:max-w-full [&_pre]:whitespace-pre-wrap"
          onInput={handleInput}
          onPaste={event => {
            event.preventDefault();
            document.execCommand('insertText', false, event.clipboardData.getData('text/plain'));
          }}
          onDrop={event => event.preventDefault()}
          onFocus={() => setIsFocused(true)}
          onBlur={() => { rememberSelection(); setIsFocused(false); }}
          onMouseUp={handleSelection}
          onKeyUp={event => {
            if (event.key === 'Escape') setShowSelectionMenu(false);
            else if (event.key !== 'Tab' && event.key !== 'Shift') handleSelection();
          }}
          style={{
            fontFamily: 'Arial, sans-serif',
            fontSize: '11pt',
            lineHeight: '1.5',
            color: '#202124',
          }}
        />
      </div>

      {/* Selection Menu */}
      {showSelectionMenu && selectionPosition && (
        <SelectionMenu
          selectedText={selectedText}
          position={selectionPosition}
          onAction={handleSelectionAction}
          onClose={() => setShowSelectionMenu(false)}
        />
      )}
      
      {/* AI Typing Assistant */}
      <TypingAssistant
        content={editorRef.current?.innerText || ''}
        onSuggestion={handleAISuggestion}
      />
    </div>
  );
}
