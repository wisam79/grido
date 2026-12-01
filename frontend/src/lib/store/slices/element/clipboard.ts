import { SetClipboardText } from '@bindings/grido/app';

import { nextZIndex, normalizeSelection } from './types';
import { sanitizeCanvasElementArray } from '../../../schema';
import { uid } from '../../../utils';

import type { ElementCross, ElementSlice } from './types';
import type { CanvasElement } from '../../types';
import type { StateCreator } from 'zustand';

export const GRIDO_CLIPBOARD_TYPE = 'web application/x-grido-elements+json';

// Without custom clipboard support, only a non-text copy can carry an opaque
// receipt in text/plain. A real text copy must remain readable in other apps.
let plainClipboardReceipt: { token: string; elements: CanvasElement[] } | undefined;
let clipboardWriteAttempt = 0;

export function getElementsForClipboardReceipt(text: string): CanvasElement[] | undefined {
  return plainClipboardReceipt?.token === text ? plainClipboardReceipt.elements : undefined;
}

async function writeElementsToClipboard(elements: CanvasElement[]) {
  const attempt = ++clipboardWriteAttempt;
  const text = elements.length === 1 && elements[0].type === 'text' ? elements[0].text : null;
  const plainText = text ?? `GRIDO_CLIPBOARD:${uid()}`;
  plainClipboardReceipt = text == null ? { token: plainText, elements } : undefined;
  try {
    const clipboard = navigator.clipboard;
    if (
      clipboard?.write &&
      typeof ClipboardItem !== 'undefined' &&
      (ClipboardItem.supports?.(GRIDO_CLIPBOARD_TYPE) ?? true)
    ) {
      await clipboard.write([
        new ClipboardItem({
          'text/plain': new Blob([plainText], { type: 'text/plain' }),
          [GRIDO_CLIPBOARD_TYPE]: new Blob([JSON.stringify(elements)], {
            type: 'application/x-grido-elements+json',
          }),
        }),
      ]);
      return;
    }
  } catch {
    // Browsers can reject custom formats even when the ClipboardItem API exists.
  }
  if (attempt !== clipboardWriteAttempt) return;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(plainText);
      return;
    }
  } catch {
    // Try the desktop bridge when browser permissions are unavailable.
  }
  if (attempt !== clipboardWriteAttempt) return;
  try {
    await SetClipboardText(plainText);
  } catch {
    // The explicit in-app clipboard remains available.
  }
}

export const createElementClipboardSlice: StateCreator<
  ElementCross,
  [],
  [],
  Pick<ElementSlice, 'copySelectedElements' | 'cutSelectedElements' | 'pasteCopiedElements'>
> = (set, get) => ({
  copySelectedElements: (targetIds) => {
    const state = get();
    const idsToCopy = targetIds && targetIds.length > 0 ? targetIds : [...state.selectedIds];
    if (idsToCopy.length === 0 && state.selectedId) {
      idsToCopy.push(state.selectedId);
    }
    if (idsToCopy.length === 0) return;

    const toCopy = state.elements.filter((el: CanvasElement) => idsToCopy.includes(el.id));
    if (toCopy.length > 0) {
      const cloned = toCopy.map((el: CanvasElement) => ({ ...el }));
      set({ clipboardElements: cloned });
      void writeElementsToClipboard(cloned);
    }
  },

  cutSelectedElements: (targetIds) => {
    const state = get();
    const idsToCut = targetIds && targetIds.length > 0 ? targetIds : [...state.selectedIds];
    const finalIds = idsToCut.length > 0 ? idsToCut : state.selectedId ? [state.selectedId] : [];
    if (finalIds.length === 0) return;

    const removableIds = finalIds.filter((id) => {
      const found = state.elements.find((e: CanvasElement) => e.id === id);
      return found && !found.locked;
    });

    if (removableIds.length === 0) return;

    const toCut = state.elements.filter((el: CanvasElement) => removableIds.includes(el.id));
    const cloned = toCut.map((el: CanvasElement) => ({ ...el }));
    set({ clipboardElements: cloned });
    void writeElementsToClipboard(cloned);

    get().removeElements(removableIds);
  },

  pasteCopiedElements: (customElements) => {
    const state = get();
    const rawClipboard =
      customElements && customElements.length > 0 ? customElements : state.clipboardElements;
    if (!rawClipboard || rawClipboard.length === 0) return;

    const clipboard = sanitizeCanvasElementArray(rawClipboard);
    if (clipboard.length === 0) return;

    const nextElements = [...state.elements];
    const newSelectedIds: string[] = [];
    const groupMappings = new Map<string, string>();

    const sortedClipboard = [...clipboard].sort((a, b) => (a.zIndex || 0) - (b.zIndex || 0));

    sortedClipboard.forEach((rawEl) => {
      const el = rawEl as unknown as CanvasElement;
      const newId = uid();

      let newGroupId = el.groupId;
      if (el.groupId) {
        newGroupId = groupMappings.get(el.groupId) ?? uid();
        groupMappings.set(el.groupId, newGroupId);
      }

      const pasted: CanvasElement = {
        ...el,
        id: newId,
        groupId: newGroupId,
        x: Math.min(el.x + 0.03, 0.9),
        y: Math.min(el.y + 0.03, 0.9),
        zIndex: nextZIndex(nextElements),
        // تحييد القفل والإخفاء: العنصر الملصوق يولد مرئياً وحراً للتحرير
        locked: false,
        visible: true,
      };

      nextElements.push(pasted);
      newSelectedIds.push(newId);
    });

    set({
      elements: nextElements,
      ...normalizeSelection(newSelectedIds, newSelectedIds[0]),
    });
    get().pushHistory();
  },
});
