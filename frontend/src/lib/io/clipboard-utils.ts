import { toast } from 'sonner';

import { blobToDataUrl } from '@/lib/canvas/canvas-blob';
import { resolveImageAspectRatio, setCachedImageAspectRatio } from '@/lib/canvas/image-dimensions';
import { sanitizeText, TEXT_MAX_LENGTH } from '@/lib/canvas/text-helpers';
import { useEditorStore } from '@/lib/editor-store';
import { getDocumentSession } from '@/lib/io/document-session';
import { ensureSlotCompatibleSource } from '@/lib/io/svg-slot-compat';
import { fetchLocalApi, isLocalApiAvailable } from '@/lib/local-api';
import { createLogger } from '@/lib/logger';
import { parseSanitizedCanvasElements } from '@/lib/schema';
import {
  getElementsForClipboardReceipt,
  GRIDO_CLIPBOARD_TYPE,
} from '@/lib/store/slices/element/clipboard';

import {
  SaveImageFromBase64,
  GetClipboardText,
  SetClipboardText,
} from '../../../wailsjs/go/main/App';

import type { CanvasElement } from '@/lib/store/types';

const logger = createLogger('clipboard-utils');

type PasteOptions = {
  canCommit?: () => boolean;
  clipboardData?: DataTransfer | null;
};

/** Capture the actual destination before any clipboard permission, I/O, or decode await. */
function capturePasteTarget(options: PasteOptions) {
  const session = getDocumentSession();
  const { mode, selectedId, slots } = useEditorStore.getState();
  const slot =
    mode === 'collage'
      ? (slots.find((item) => item.id === selectedId) ??
        slots.find((item) => !item.imageSrc) ??
        slots[0])
      : undefined;
  const canCommit = () =>
    session === getDocumentSession() &&
    mode === useEditorStore.getState().mode &&
    options.canCommit?.() !== false;
  const canPlaceImage = () => {
    if (!canCommit()) return false;
    if (mode !== 'collage') return true;
    if (!slot) return false;
    const current = useEditorStore.getState().slots.find((item) => item.id === slot.id);
    return !!current && current.imageSrc === slot.imageSrc;
  };
  return { mode, slot, canCommit, canPlaceImage };
}

type PasteTarget = ReturnType<typeof capturePasteTarget>;

/** Both native paste events and the Clipboard API use the same placement contract. */
async function pasteImage(blob: Blob, target: PasteTarget): Promise<boolean> {
  if (!target.canPlaceImage()) return false;
  try {
    let src: string | null = null;
    let aspect: number | null = null;
    if (isLocalApiAvailable()) {
      try {
        const response = await fetchLocalApi(`${window.location.origin}/api/upload-media`, {
          method: 'POST',
          body: blob,
        });
        if (!target.canPlaceImage()) return false;
        if (response.ok) {
          const result = (await response.json()) as {
            status?: string;
            imageSrc?: string;
            aspectRatio?: number;
          };
          if (!target.canPlaceImage()) return false;
          if (result?.status === 'success' && result.imageSrc) {
            src = result.imageSrc;
            if (
              result.aspectRatio &&
              Number.isFinite(result.aspectRatio) &&
              result.aspectRatio > 0
            ) {
              aspect = result.aspectRatio;
              setCachedImageAspectRatio(src, aspect);
            }
          }
        }
      } catch {
        // Fall back to the desktop bridge if binary upload is unavailable.
      }
    }
    if (!target.canPlaceImage()) return false;
    if (!src) {
      const dataUrl = await blobToDataUrl(blob);
      if (!target.canPlaceImage()) return false;
      src = await SaveImageFromBase64(dataUrl);
    }
    if (!src || !target.canPlaceImage()) return false;

    if (target.slot) {
      const slotSrc = await ensureSlotCompatibleSource(src);
      if (!target.canPlaceImage()) return false;
      // Replacement also awaits aspect measurements. Keep ownership until its write.
      return await useEditorStore
        .getState()
        .setSlotImage(target.slot.id, slotSrc, target.canPlaceImage);
    }
    const resolvedAspect = aspect ?? (await resolveImageAspectRatio(src));
    if (!target.canPlaceImage()) return false;
    useEditorStore.getState().addImageElement(src, resolvedAspect);
    return true;
  } catch (err) {
    if (target.canPlaceImage()) logger.warn('Failed to paste clipboard image', err);
    return false;
  }
}

function parseStructuredClipboard(raw: string): CanvasElement[] | null {
  try {
    const parsed = parseSanitizedCanvasElements(JSON.parse(raw));
    // The project schema permits legacy omissions; the clipboard must contain real elements.
    if (
      !parsed?.every((element) => {
        if (element.type === 'image') return !!element.imageSrc;
        if (element.type === 'shape') return !!element.shape;
        return element.text !== undefined && element.fontSize !== undefined && element.fontSize > 0;
      })
    )
      return null;
    return parsed as CanvasElement[];
  } catch {
    return null;
  }
}

function pasteText(text: string, target: PasteTarget): boolean {
  if (!target.canCommit()) return false;
  const copied = getElementsForClipboardReceipt(text);
  if (copied) {
    useEditorStore.getState().pasteCopiedElements(copied);
    return true;
  }
  if (target.mode === 'collage') return false;
  const sanitized = sanitizeText(text);
  if (!sanitized.trim()) return false;
  if (text.length > TEXT_MAX_LENGTH) {
    toast.info(`تم اقتطاع النص الطويل إلى ${TEXT_MAX_LENGTH} حرفاً`);
  }
  useEditorStore.getState().addTextElement(sanitized);
  return true;
}

/** Paste a native receipt, or read the system clipboard for keyboard/menu commands. */
export async function pasteFromClipboardOrStore(options: PasteOptions = {}): Promise<boolean> {
  const target = capturePasteTarget(options);
  if (!target.canCommit()) return false;

  const data = options.clipboardData;
  if (data) {
    const structured = data.getData(GRIDO_CLIPBOARD_TYPE);
    const elements = structured && parseStructuredClipboard(structured);
    if (elements) {
      useEditorStore.getState().pasteCopiedElements(elements);
      return true;
    }
    for (const item of Array.from(data.items ?? [])) {
      if (!item.type.startsWith('image/')) continue;
      const file = item.getAsFile();
      if (file) return pasteImage(file, target);
    }
    const text = data.getData('text/plain');
    if (text) return pasteText(text, target);
    if (data.types.length) return false;
  }

  const clipboard = navigator.clipboard;
  let systemRead = false;
  if (clipboard?.read) {
    try {
      const items = await clipboard.read();
      if (!target.canCommit()) return false;
      systemRead = true;
      for (const item of items) {
        if (!item.types.includes(GRIDO_CLIPBOARD_TYPE)) continue;
        try {
          const raw = await (await item.getType(GRIDO_CLIPBOARD_TYPE)).text();
          if (!target.canCommit()) return false;
          const elements = parseStructuredClipboard(raw);
          if (elements) {
            useEditorStore.getState().pasteCopiedElements(elements);
            return true;
          }
        } catch {
          // Invalid or unreadable custom data does not override the public formats.
        }
        if (!target.canCommit()) return false;
      }
      for (const item of items) {
        const imageType = item.types.find((type) => type.startsWith('image/'));
        if (!imageType) continue;
        if (!target.canPlaceImage()) return false;
        const blob = await item.getType(imageType);
        return pasteImage(blob, target);
      }
      for (const item of items) {
        if (!item.types.includes('text/plain')) continue;
        const text = await (await item.getType('text/plain')).text();
        return pasteText(text, target);
      }
    } catch (err) {
      logger.warn('System clipboard item read failed, falling back to plain text', err);
    }
  }

  if (!target.canCommit()) return false;
  try {
    const text = await clipboard?.readText?.();
    if (!target.canCommit()) return false;
    if (text) return pasteText(text, target);
  } catch (err) {
    logger.warn('System clipboard text read not permitted, falling back to Wails', err);
  }

  if (!target.canCommit()) return false;
  try {
    const text = await GetClipboardText();
    if (!target.canCommit()) return false;
    if (text) return pasteText(text, target);
  } catch {
    // Browser-only environments may have no desktop bridge.
  }

  if (!target.canCommit() || systemRead) return false;
  const state = useEditorStore.getState();
  if (state.clipboardElements.length === 0) return false;
  state.pasteCopiedElements();
  return true;
}

/**
 * Copies a PNG base64 Data URL directly to clipboard as an Image Blob.
 */
export async function copyPngDataUrlToClipboard(pngDataUrl: string): Promise<boolean> {
  try {
    if (!navigator.clipboard || typeof ClipboardItem === 'undefined') {
      return false;
    }
    const res = await fetch(pngDataUrl);
    const blob = await res.blob();
    await navigator.clipboard.write([
      new ClipboardItem({
        [blob.type]: blob,
      }),
    ]);
    return true;
  } catch (err) {
    logger.error('Failed to copy image blob to clipboard', err);
    return false;
  }
}

/**
 * Copies raw SVG vector markup code directly to clipboard as text.
 */
export async function copySvgCodeToClipboard(svgString: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(svgString);
      return true;
    }
  } catch (err) {
    logger.warn('navigator.clipboard.writeText failed, falling back to Wails', err);
  }

  // استخدام بديل Wails الأصلي
  if (typeof SetClipboardText === 'function') {
    try {
      await SetClipboardText(svgString);
      return true;
    } catch (wErr) {
      logger.error('Wails SetClipboardText failed', wErr);
    }
  }

  return false;
}
