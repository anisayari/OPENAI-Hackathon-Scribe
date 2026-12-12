'use client';

import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { PenTool, Search, Sparkles, Languages, BookOpen, MessageSquare } from 'lucide-react';

interface SelectionMenuProps {
  selectedText: string;
  position: { x: number; y: number };
  onAction: (action: string, text: string) => void;
  onClose: () => void;
}

const actions = [
  { icon: PenTool, label: 'Rewrite', action: 'rewrite', description: 'Improve writing style' },
  { icon: Sparkles, label: 'Expand', action: 'expand', description: 'Add more detail' },
  { icon: BookOpen, label: 'Summarize', action: 'summarize', description: 'Make it concise' },
  { icon: Search, label: 'Research', action: 'research', description: 'Find sources online' },
  { icon: Languages, label: 'Translate', action: 'translate', description: 'Convert to another language' },
  { icon: MessageSquare, label: 'Explain', action: 'explain', description: 'Clarify meaning' },
];

export default function SelectionMenu({ selectedText, position, onAction, onClose }: SelectionMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const source = useRef<{ editor: HTMLElement; range: Range } | null>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    const selection = window.getSelection();
    const editor = document.activeElement;
    const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
    source.current = range && editor instanceof HTMLElement && editor.contains(range.commonAncestorContainer)
      && selection?.toString() === selectedText ? { editor, range: range.cloneRange() } : null;

    // Position is the centre just below the selection, in viewport coordinates.
    const viewport = window.visualViewport;
    const place = () => {
      const margin = 8;
      const left = (viewport?.offsetLeft ?? 0) + margin;
      const top = (viewport?.offsetTop ?? 0) + margin;
      const availableWidth = Math.max(0, (viewport?.width ?? window.innerWidth) - margin * 2);
      const availableHeight = Math.max(0, (viewport?.height ?? window.innerHeight) - margin * 2);
      menu.style.maxWidth = `${availableWidth}px`;
      menu.style.maxHeight = `${availableHeight}px`;
      const { width, height } = menu.getBoundingClientRect();
      const bounds = source.current?.range.getBoundingClientRect?.();
      const center = bounds ? bounds.left + bounds.width / 2 : position.x;
      const below = bounds ? bounds.bottom + 5 : position.y;
      const above = (bounds ? bounds.top - 5 : position.y - 10) - height;
      const rightmost = left + availableWidth - width;
      const lowest = top + availableHeight - height;
      menu.style.left = `${Math.max(left, Math.min(center - width / 2, rightmost))}px`;
      menu.style.top = `${Math.max(top, Math.min(below <= lowest ? below : above, lowest))}px`;
    };

    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, { passive: true });
    viewport?.addEventListener('resize', place);
    viewport?.addEventListener('scroll', place);
    return () => {
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place);
      viewport?.removeEventListener('resize', place);
      viewport?.removeEventListener('scroll', place);
    };
  }, [position, selectedText]);

  const returnToEditor = useCallback(() => {
    const saved = source.current;
    if (!saved || !menuRef.current?.contains(document.activeElement)) return;
    if (!saved.editor.isConnected || !saved.editor.contains(saved.range.commonAncestorContainer)) return;
    saved.editor.focus({ preventScroll: true });
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(saved.range);
  }, []);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const firstButton = menuRef.current?.querySelector('button');
      if (event.key === 'Escape' ||
          (event.key === 'Tab' && event.shiftKey && document.activeElement === firstButton)) {
        event.preventDefault();
        returnToEditor();
        onClose();
      }
    };
    const closeOutside = (event: Event) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) {
        if (event.type === 'focusin' && event.target === source.current?.editor) return;
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('mousedown', closeOutside);
    document.addEventListener('focusin', closeOutside);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('mousedown', closeOutside);
      document.removeEventListener('focusin', closeOutside);
    };
  }, [onClose, returnToEditor]);

  return (
    <div
      ref={menuRef}
      role="group"
      aria-label="Selected text actions"
      className="fixed z-50 w-72 overflow-y-auto overscroll-contain rounded-lg border border-gray-200 bg-white p-2 shadow-xl [overflow-wrap:anywhere]"
      onMouseDown={event => event.preventDefault()}
    >
      <div className="mb-1 border-b border-gray-100 px-3 py-2 text-xs text-gray-500">
        Selected: {selectedText.length > 30 ? selectedText.substring(0, 30) + '...' : selectedText}
      </div>
      <div className="grid grid-cols-2 gap-1">
        {actions.map(item => (
          <button
            key={item.action}
            type="button"
            onClick={() => {
              returnToEditor();
              onAction(item.action, selectedText);
            }}
            className="group flex min-w-0 items-center gap-2 rounded-md px-2 py-2 text-left transition-colors hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600"
            title={item.description}
          >
            <item.icon aria-hidden="true" className="h-4 w-4 shrink-0 text-gray-600 group-hover:text-blue-600" />
            <span className="min-w-0 text-sm text-gray-700 group-hover:text-blue-700">{item.label}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
