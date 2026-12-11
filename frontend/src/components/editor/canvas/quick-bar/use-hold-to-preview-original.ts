import { useLayoutEffect, useRef } from 'react';

import { useCanvasInteraction } from '@/lib/canvas/canvas-interaction-store';
import { useEditorStore } from '@/lib/editor-store';
import { getDocumentSession } from '@/lib/io/document-session';

import type { OriginalImagePreviewHold } from '@/lib/canvas/canvas-interaction-store';
import type { KeyboardEvent, PointerEvent } from 'react';

const RELEASE_EVENTS = ['mouseup', 'pointerup', 'pointercancel', 'keyup', 'blur'] as const;

export function useHoldToPreviewOriginal(
  kind: OriginalImagePreviewHold['kind'],
  id: string,
  sources: { imageSrc?: string; originalImageSrc?: string } | undefined,
) {
  const endHoldRef = useRef<(() => void) | null>(null);
  const editedSrc = sources?.imageSrc;
  const originalSrc = sources?.originalImageSrc;

  useLayoutEffect(() => () => endHoldRef.current?.(), [kind, id, editedSrc, originalSrc]);

  const startHold = () => {
    if (!editedSrc || !originalSrc || editedSrc === originalSrc) return false;
    const state = useEditorStore.getState();
    const session = getDocumentSession();
    const matches = (live: typeof state) => {
      if (
        getDocumentSession() !== session ||
        live.mode !== state.mode ||
        live.selectedId !== state.selectedId ||
        live.selectedIds.length !== state.selectedIds.length
      )
        return false;
      const target =
        kind === 'slot'
          ? live.slots.find((slot) => slot.id === id)
          : live.elements.find((el) => el.id === id && el.type === 'image');
      return (
        target &&
        'imageSrc' in target &&
        target.imageSrc === editedSrc &&
        target.originalImageSrc === originalSrc
      );
    };
    if (!matches(state)) return false;
    if (endHoldRef.current) return true;

    const hold = { kind, id, editedSrc, originalSrc, session };
    const endHold = () => {
      if (endHoldRef.current !== endHold) return;
      endHoldRef.current = null;
      for (const name of RELEASE_EVENTS) window.removeEventListener(name, endHold, true);
      unsubscribeEditor();
      unsubscribeInteraction();
      useCanvasInteraction.setState((current) =>
        current.originalImagePreview === hold ? { originalImagePreview: null } : current,
      );
    };
    const unsubscribeEditor = useEditorStore.subscribe((live) => {
      if (!matches(live)) endHold();
    });
    const unsubscribeInteraction = useCanvasInteraction.subscribe((live) => {
      if (live.originalImagePreview !== hold) endHold();
    });
    endHoldRef.current = endHold;
    for (const name of RELEASE_EVENTS) window.addEventListener(name, endHold, true);
    useCanvasInteraction.setState({ originalImagePreview: hold });
    return true;
  };

  return {
    onPointerDown: (event: PointerEvent<HTMLButtonElement>) => {
      if (event.button !== 0) return;
      if (startHold()) event.preventDefault();
    },
    onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
      if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
        if (startHold()) event.preventDefault();
      }
    },
  };
}
