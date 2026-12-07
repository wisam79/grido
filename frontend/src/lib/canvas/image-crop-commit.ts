import { toast } from 'sonner';

import { SaveImageFromBase64 } from '@bindings/grido/app';

import {
  getCollageGeometry,
  getSlotRect,
  isBakedCollageLayout,
} from '@/lib/canvas/collage-geometry';
import { pxToMm } from '@/lib/canvas/units';
import { useEditorStore } from '@/lib/editor-store';
import { getDocumentSession } from '@/lib/io/document-session';
import { createLogger } from '@/lib/logger';
import { getEffectiveDpi } from '@/lib/templates';
import { wailsIsDesktop } from '@/lib/wails-env';
import { toErrorMessage } from '@/lib/wails-error';

import type { PhysicalDimensionsMm } from '@/lib/canvas/crop-math';
import type { CanvasElement, ImageElement } from '@/lib/store/types';

const logger = createLogger('image-crop-commit');

export interface CommitImageElementCropOptions {
  elementId: string;
  expectedImageSrc: string;
  cropped: string;
  dims?: { width: number; height: number };
  session?: number;
  isActive?: () => boolean;
  isMounted?: () => boolean;
  onUpdate?: (id: string, patch: Partial<CanvasElement>) => void;
}

function decodeImageDimensions(src: string): Promise<{ width: number; height: number }> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const cleanup = () => {
      img.onload = null;
      img.onerror = null;
      img.src = '';
    };
    img.onload = () => {
      const size = {
        width: img.naturalWidth || img.width,
        height: img.naturalHeight || img.height,
      };
      cleanup();
      resolve(size);
    };
    img.onerror = () => {
      cleanup();
      reject(new Error('فشل قراءة القص'));
    };
    img.src = src;
  });
}

/**
 * مصدر الحقيقة الموحد لحفظ نتيجة قص صورة في الوضع الحر:
 * - يتحقق من طزاجة الهدف والجلسة والتركيب قبل وبعد العمليات غير المتزامنة.
 * - يحفظ `originalImageSrc` عند أول قص أو تعديل فقط دون مسح الأصل السابق.
 * - يحدّث نسبة ارتفاع العنصر ويدفع خطوة تراجع واحدة في التاريخ.
 */
export async function commitImageElementCrop(
  options: CommitImageElementCropOptions,
): Promise<boolean> {
  const startSession = options.session ?? getDocumentSession();

  const getLiveElement = (): ImageElement | null => {
    const item = useEditorStore.getState().elements.find((el) => el.id === options.elementId);
    return item && item.type === 'image' && !item.locked ? item : null;
  };

  const isCurrent = (): boolean => {
    if (options.isMounted && !options.isMounted()) return false;
    if (options.isActive && !options.isActive()) return false;
    if (getDocumentSession() !== startSession) return false;
    const live = getLiveElement();
    return live !== null && live.imageSrc === options.expectedImageSrc;
  };

  try {
    if (!isCurrent()) return false;

    let localPath = options.cropped;
    if (wailsIsDesktop() && options.cropped.startsWith('data:image/')) {
      const savedPath = await SaveImageFromBase64(options.cropped);
      if (savedPath) {
        localPath = savedPath;
      }
    }
    if (!isCurrent()) return false;

    let resolvedDims = options.dims;
    if (
      !resolvedDims ||
      !Number.isFinite(resolvedDims.width) ||
      !Number.isFinite(resolvedDims.height) ||
      resolvedDims.width <= 0 ||
      resolvedDims.height <= 0
    ) {
      resolvedDims = await decodeImageDimensions(options.cropped);
    }
    if (!isCurrent()) return false;

    const { width: w, height: h } = resolvedDims;
    if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) {
      throw new Error('فشل قراءة أبعاد القص');
    }

    const state = useEditorStore.getState();
    const live = getLiveElement();
    if (!live || live.imageSrc !== options.expectedImageSrc) return false;

    const croppedAspect = w / h;
    const canvasRatio = state.canvasHeight > 0 ? state.canvasWidth / state.canvasHeight : 1;
    const newHeight = (live.width * canvasRatio) / croppedAspect;
    const originalImageSrc = live.originalImageSrc || live.imageSrc;

    const apply = options.onUpdate ?? state.updateElement;
    apply(live.id, {
      imageSrc: localPath,
      height: newHeight,
      originalImageSrc,
      cropZoom: undefined,
      cropPanX: undefined,
      cropPanY: undefined,
    });

    state.setLastEditedImage(localPath);
    state.setLastEditedImageAspect(croppedAspect);
    state.pushHistory();
    return true;
  } catch (err) {
    if (isCurrent()) {
      logger.error('Failed to save cropped image:', err);
      toast.error(toErrorMessage(err, 'فشل حفظ القص'));
    }
    return false;
  }
}

/** Freeze the target when the slot crop dialog opens, not when Save is pressed. */
export function captureSlotCrop(slotId: string) {
  const state = useEditorStore.getState();
  const slot = state.slots.find((item) => item.id === slotId);
  if (state.mode !== 'collage' || !slot?.imageSrc) return null;
  const { imageSrc, originalImageSrc } = slot;
  const session = getDocumentSession();
  let closed = false;
  let attempt = 0;

  let targetAspect: number | undefined;
  let targetAspectLabel: string | undefined;
  let targetPhysicalMm: PhysicalDimensionsMm | undefined;

  const dpi = getEffectiveDpi(
    state.canvasWidth,
    state.canvasHeight,
    state.printSettings.dpi || 300,
  );
  const geo = getCollageGeometry(
    state.canvasWidth,
    state.canvasHeight,
    state.collageMargin,
    state.collageGap,
    isBakedCollageLayout(state.collageTemplate),
  );
  const rect = getSlotRect(slot, geo);
  if (
    Number.isFinite(rect.width) &&
    Number.isFinite(rect.height) &&
    rect.width > 0 &&
    rect.height > 0
  ) {
    targetAspect = rect.width / rect.height;
    const wMM = pxToMm(rect.width, dpi);
    const hMM = pxToMm(rect.height, dpi);
    if (Number.isFinite(wMM) && Number.isFinite(hMM) && wMM > 0 && hMM > 0) {
      targetPhysicalMm = { wMM, hMM };
      targetAspectLabel = `أبعاد الخلية (${Math.round(wMM)}×${Math.round(hMM)} مم)`;
    } else {
      targetAspectLabel = 'أبعاد الخلية';
    }
  }

  return {
    imageSrc,
    originalImageSrc,
    targetAspect,
    targetAspectLabel,
    targetPhysicalMm,
    cancel: () => {
      closed = true;
    },
    onSave: async (
      cropped: string,
      _dims?: { width: number; height: number },
      isActive?: () => boolean,
    ): Promise<boolean> => {
      const currentAttempt = ++attempt;
      const getCurrentSlot = () => {
        if (closed || currentAttempt !== attempt || isActive?.() === false) return;
        if (getDocumentSession() !== session) return;
        const live = useEditorStore.getState();
        if (live.mode !== 'collage') return;
        return live.slots.find((item) => item.id === slotId && item.imageSrc === imageSrc);
      };

      try {
        if (!getCurrentSlot()) return false;
        const path =
          wailsIsDesktop() && cropped.startsWith('data:image/')
            ? await SaveImageFromBase64(cropped)
            : cropped;
        const liveSlot = getCurrentSlot();
        if (!liveSlot) return false;
        if (!path) throw new Error('فشل حفظ القص');

        const live = useEditorStore.getState();
        closed = true;
        live.updateSlot(slotId, {
          imageSrc: path,
          originalImageSrc: liveSlot.originalImageSrc || imageSrc,
          dragX: 0,
          dragY: 0,
          zoom: 1,
          cropMode: 'centered',
        });
        live.pushHistory();
        return true;
      } catch (err) {
        if (getCurrentSlot()) {
          logger.error('Failed to save cropped slot image:', err);
          toast.error(toErrorMessage(err, 'فشل حفظ القص'));
        }
        return false;
      }
    },
  };
}

/** تثبيت هدف تعديل العزل اليدوي لخانة الكولاج لحظة فتح الحوار. */
export function captureSlotRefine(slotId: string) {
  const state = useEditorStore.getState();
  const slot = state.slots.find((item) => item.id === slotId);
  if (state.mode !== 'collage' || !slot?.imageSrc || !slot?.originalImageSrc) return null;
  const { imageSrc, originalImageSrc } = slot;
  const session = getDocumentSession();
  let closed = false;

  return {
    element: {
      id: slot.id,
      imageSrc,
      originalImageSrc,
    },
    cancel: () => {
      closed = true;
    },
    onSave: (newImageSrc: string, isActive?: () => boolean): boolean => {
      if (closed || isActive?.() === false) return false;
      if (getDocumentSession() !== session) return false;
      const live = useEditorStore.getState();
      if (live.mode !== 'collage') return false;
      const liveSlot = live.slots.find((item) => item.id === slotId && item.imageSrc === imageSrc);
      if (!liveSlot) return false;

      closed = true;
      live.updateSlot(slotId, { imageSrc: newImageSrc });
      live.setLastEditedImage(newImageSrc);
      live.pushHistory();
      return true;
    },
  };
}
