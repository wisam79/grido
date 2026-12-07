import { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';
import { toast } from 'sonner';

import { FluentSliderField } from '@/components/ui/blocks';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogCloseButton,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/huge-icon';
import {
  PaintBrush,
  Eraser,
  Sparkle,
  Hand,
  MagnifyingGlassPlus,
  MagnifyingGlassMinus,
  ArrowCounterClockwise,
  ArrowUUpLeft,
  ArrowUUpRight,
  ArrowsInLineHorizontal,
  Eye,
  FloppyDisk,
  PaintBucket,
} from '@/components/ui/icons';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  previewWhite,
  previewBlack,
  previewBlue,
  previewChecker,
  previewOverlayMask,
} from '@/lib/canvas/canvas-colors';
import {
  applyBrushSegment,
  applyMagicEraser,
  computeZoomAroundPoint,
  REFINE_MAX_SCALE,
  REFINE_MIN_SCALE,
  RefineHistoryStack,
  releaseRefineBgScratchBuffers,
} from '@/lib/canvas/refine-bg-engine';
import { getDocumentSession } from '@/lib/io/document-session';
import { uploadCanvasBlob } from '@/lib/io/media-upload';
import { createLogger } from '@/lib/logger';
import { cn } from '@/lib/utils';
import { toErrorMessage } from '@/lib/wails-error';

import type { RefinePreviewBg, RefineTool } from '@/lib/canvas/refine-bg-engine';

const logger = createLogger('refine-bg-dialog');

interface RefineBgDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  element: { id?: string; imageSrc?: string; originalImageSrc?: string };
  onSave: (
    newImageSrc: string,
    isActive?: () => boolean,
  ) => void | boolean | Promise<void | boolean>;
}

const TOOL_ITEMS: {
  id: RefineTool;
  label: string;
  shortcut: string;
  icon: typeof Eraser;
}[] = [
  { id: 'erase', label: 'ممحاة', shortcut: 'E', icon: Eraser },
  { id: 'restore', label: 'استرجاع', shortcut: 'R', icon: PaintBrush },
  { id: 'defringe', label: 'تشذيب الحواف', shortcut: 'D', icon: PaintBucket },
  { id: 'magic', label: 'تحديد ذكي', shortcut: 'W', icon: Sparkle },
  { id: 'pan', label: 'تحريك', shortcut: 'H', icon: Hand },
];

const KEY_TO_TOOL: Record<string, RefineTool> = {
  e: 'erase',
  r: 'restore',
  d: 'defringe',
  w: 'magic',
  h: 'pan',
};

const BRUSH_MIN = 4;
const BRUSH_MAX = 150;

function isEditableTextTarget(target: HTMLElement | null): boolean {
  return (
    target?.tagName === 'INPUT' ||
    target?.tagName === 'TEXTAREA' ||
    target?.tagName === 'SELECT' ||
    Boolean(target?.isContentEditable)
  );
}

function isInteractiveTarget(target: HTMLElement | null): boolean {
  return (
    isEditableTextTarget(target) ||
    Boolean(target?.closest?.('button, a, [role="combobox"], [role="slider"], [role="switch"]'))
  );
}

export function RefineBgDialog({ open, onOpenChange, element, onSave }: RefineBgDialogProps) {
  const [tool, setTool] = useState<RefineTool>('erase');
  const [brushSize, setBrushSize] = useState(24);
  const [brushHardness, setBrushHardness] = useState(75);
  const [tolerance, setTolerance] = useState(20);
  const [magicContiguous, setMagicContiguous] = useState(true);
  const [magicFeather, setMagicFeather] = useState(true);
  const [previewBg, setPreviewBg] = useState<RefinePreviewBg>('checker');
  const [isComparingOriginal, setIsComparingOriginal] = useState(false);

  const [cursorPos, setCursorPos] = useState<{
    x: number;
    y: number;
    visible: boolean;
    fitRatio?: number;
  }>({
    x: 0,
    y: 0,
    visible: false,
    fitRatio: 1,
  });

  const [isSpacePressed, setIsSpacePressed] = useState(false);
  const [isPanningActive, setIsPanningActive] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const saveAttemptRef = useRef(0);
  const saveInFlightRef = useRef(false);
  const dialogSessionRef = useRef(0);
  const latestSourceRef = useRef(element.imageSrc);

  useLayoutEffect(() => {
    latestSourceRef.current = element.imageSrc;
  }, [element.imageSrc]);

  useEffect(() => {
    dialogSessionRef.current += 1;
    return () => {
      dialogSessionRef.current += 1;
    };
  }, [open, element.id]);

  useEffect(() => {
    saveAttemptRef.current += 1;
    saveInFlightRef.current = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsSaving(false);
    setIsComparingOriginal(false);
    setIsPanningActive(false);
    return () => {
      saveAttemptRef.current += 1;
      saveInFlightRef.current = false;
    };
  }, [open, element.id, element.imageSrc, element.originalImageSrc]);

  const [scale, setScale] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const scaleRef = useRef(scale);
  const panRef = useRef(pan);
  useLayoutEffect(() => {
    scaleRef.current = scale;
    panRef.current = pan;
  }, [scale, pan]);

  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const [originalImage, setOriginalImage] = useState<HTMLImageElement | null>(null);
  const [currentImage, setCurrentImage] = useState<HTMLImageElement | null>(null);
  const [historyMeta, setHistoryMeta] = useState({
    canUndo: false,
    canRedo: false,
    canReset: false,
  });

  const workingImageDataRef = useRef<ImageData | null>(null);
  const originalImageDataRef = useRef<ImageData | null>(null);
  const historyRef = useRef<RefineHistoryStack | null>(null);

  const isDrawing = useRef(false);
  const strokeChangedRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const lastPos = useRef<{ x: number; y: number } | null>(null);
  const isPanning = useRef(false);
  const panStart = useRef({ x: 0, y: 0 });
  const compareCleanupRef = useRef<(() => void) | null>(null);

  const syncHistoryMeta = useCallback(() => {
    const stack = historyRef.current;
    setHistoryMeta({
      canUndo: Boolean(stack?.canUndo),
      canRedo: Boolean(stack?.canRedo),
      canReset: Boolean(stack?.isDirty),
    });
  }, []);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      dialogSessionRef.current += 1;
      saveAttemptRef.current += 1;
      saveInFlightRef.current = false;
      setIsSaving(false);
      setIsComparingOriginal(false);
      setIsPanningActive(false);
      isPanning.current = false;
      isDrawing.current = false;
      compareCleanupRef.current?.();
      compareCleanupRef.current = null;
    }
    onOpenChange(next);
  };

  const applyZoom = useCallback(
    (targetScale: number, cursorFromCenter: { x: number; y: number } = { x: 0, y: 0 }) => {
      const next = computeZoomAroundPoint(
        scaleRef.current,
        panRef.current,
        targetScale,
        cursorFromCenter,
      );
      scaleRef.current = next.scale;
      panRef.current = next.pan;
      setScale(next.scale);
      setPan(next.pan);
    },
    [],
  );

  const handleResetView = useCallback(() => {
    scaleRef.current = 1;
    panRef.current = { x: 0, y: 0 };
    setScale(1);
    setPan({ x: 0, y: 0 });
  }, []);

  const restoreSnapshotToCanvas = useCallback(
    (snapshot: Uint8ClampedArray | null) => {
      if (!snapshot) return false;
      const canvas = canvasRef.current;
      const working = workingImageDataRef.current;
      if (!canvas || !working) return false;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return false;

      if (working.data.length === snapshot.length) {
        working.data.set(snapshot);
      }
      ctx.putImageData(working, 0, 0);
      syncHistoryMeta();
      return true;
    },
    [syncHistoryMeta],
  );

  const handleUndo = useCallback(() => {
    const snap = historyRef.current?.undo() ?? null;
    restoreSnapshotToCanvas(snap);
  }, [restoreSnapshotToCanvas]);

  const handleRedo = useCallback(() => {
    const snap = historyRef.current?.redo() ?? null;
    restoreSnapshotToCanvas(snap);
  }, [restoreSnapshotToCanvas]);

  const handleResetEdits = useCallback(() => {
    const snap = historyRef.current?.resetToInitial() ?? null;
    if (restoreSnapshotToCanvas(snap)) {
      toast.info('تمت إعادة ضبط التعديلات');
    }
  }, [restoreSnapshotToCanvas]);

  const startHoldCompare = useCallback(() => {
    compareCleanupRef.current?.();
    setIsComparingOriginal(true);
    const stop = () => {
      setIsComparingOriginal(false);
      window.removeEventListener('pointerup', stop);
      window.removeEventListener('pointercancel', stop);
      window.removeEventListener('blur', stop);
      compareCleanupRef.current = null;
    };
    window.addEventListener('pointerup', stop);
    window.addEventListener('pointercancel', stop);
    window.addEventListener('blur', stop);
    compareCleanupRef.current = stop;
  }, []);

  useEffect(() => {
    return () => {
      compareCleanupRef.current?.();
      compareCleanupRef.current = null;
    };
  }, []);

  // Global keyboard shortcuts and mouse wheel zoom while open
  useEffect(() => {
    if (!open) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setCursorPos((p) => ({ ...p, visible: false }));
      setIsSpacePressed(false);
      setIsComparingOriginal(false);
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const hasMod = e.ctrlKey || e.metaKey;

      if (hasMod && !e.altKey && !isEditableTextTarget(target)) {
        const lower = e.key.toLowerCase();
        if (lower === 'z') {
          e.preventDefault();
          e.stopPropagation();
          if (e.shiftKey) handleRedo();
          else handleUndo();
          return;
        }
        if (lower === 'y') {
          e.preventDefault();
          e.stopPropagation();
          handleRedo();
          return;
        }
      }

      // 🛡️ لا تسرق ضربات حقول الإدخال والأزرار: الكتابة والمسافة للتفعيل تبقى لمالكها.
      if (isInteractiveTarget(target) || hasMod || e.altKey) {
        return;
      }

      if (e.code === 'Space') {
        e.preventDefault();
        e.stopPropagation();
        setIsSpacePressed(true);
        return;
      }

      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        e.stopPropagation();
        applyZoom(scaleRef.current * 1.25);
        return;
      }

      if (e.key === '-') {
        e.preventDefault();
        e.stopPropagation();
        applyZoom(scaleRef.current / 1.25);
        return;
      }

      if (e.key === '0') {
        e.preventDefault();
        e.stopPropagation();
        handleResetView();
        return;
      }

      if (e.key === '[' || e.key === ']') {
        e.preventDefault();
        e.stopPropagation();
        const delta = (e.shiftKey ? 10 : 5) * (e.key === ']' ? 1 : -1);
        setBrushSize((prev) => Math.max(BRUSH_MIN, Math.min(BRUSH_MAX, prev + delta)));
        return;
      }

      if (e.key === '\\') {
        e.preventDefault();
        e.stopPropagation();
        setIsComparingOriginal(true);
        return;
      }

      const mappedTool = KEY_TO_TOOL[e.key.toLowerCase()];
      if (mappedTool) {
        e.preventDefault();
        e.stopPropagation();
        setTool(mappedTool);
      }
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') {
        if (!isInteractiveTarget(e.target as HTMLElement | null)) {
          e.preventDefault();
        }
        setIsSpacePressed(false);
      }
      if (e.key === '\\') {
        setIsComparingOriginal(false);
      }
    };

    const handleWindowBlur = () => {
      setIsSpacePressed(false);
      setIsComparingOriginal(false);
    };

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      const container = containerRef.current;
      let cursorFromCenter = { x: 0, y: 0 };
      if (container) {
        const rect = container.getBoundingClientRect();
        cursorFromCenter = {
          x: e.clientX - (rect.left + rect.width / 2),
          y: e.clientY - (rect.top + rect.height / 2),
        };
      }
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      applyZoom(scaleRef.current * factor, cursorFromCenter);
    };

    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('keyup', handleKeyUp);
    window.addEventListener('blur', handleWindowBlur);
    const container = containerRef.current;
    if (container) {
      container.addEventListener('wheel', handleWheel, { passive: false });
    }

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('keyup', handleKeyUp);
      window.removeEventListener('blur', handleWindowBlur);
      if (container) {
        container.removeEventListener('wheel', handleWheel);
      }
    };
  }, [open, applyZoom, handleRedo, handleResetView, handleUndo]);

  // Load current & original images aligned to working canvas natural dimensions
  useEffect(() => {
    if (!open || !element.imageSrc) return;
    const effectiveOriginalSrc = element.originalImageSrc || element.imageSrc;

    let isCancelled = false;
    let origImg: HTMLImageElement | null = null;
    let curImg: HTMLImageElement | null = null;

    const loadImages = async () => {
      try {
        origImg = new Image();
        curImg = new Image();

        await Promise.all([
          new Promise((resolve, reject) => {
            origImg!.onload = resolve;
            origImg!.onerror = reject;
            origImg!.src = effectiveOriginalSrc;
          }),
          new Promise((resolve, reject) => {
            curImg!.onload = resolve;
            curImg!.onerror = reject;
            curImg!.src = element.imageSrc!;
          }),
        ]);

        if (isCancelled) return;

        const w = curImg!.naturalWidth || curImg!.width || 300;
        const h = curImg!.naturalHeight || curImg!.height || 150;

        // محاذاة أبعاد الصورة الأصلية مع أبعاد صورة العمل لضمان تطابق البكسلات في الاسترجاع والتحديد الذكي
        const tempCanvas = document.createElement('canvas');
        tempCanvas.width = w;
        tempCanvas.height = h;
        const tempCtx = tempCanvas.getContext('2d', { willReadFrequently: true });
        if (tempCtx) {
          tempCtx.drawImage(origImg!, 0, 0, w, h);
          originalImageDataRef.current = tempCtx.getImageData(0, 0, w, h);
        }

        setOriginalImage(origImg!);
        setCurrentImage(curImg!);
        handleResetView();
      } catch (err) {
        if (!isCancelled) {
          logger.error('Failed to load images for refinement:', err);
          toast.error(toErrorMessage(err, 'فشل تحميل الصور للتعديل'));
        }
      }
    };

    loadImages();
    return () => {
      isCancelled = true;
      if (origImg) {
        origImg.onload = null;
        origImg.onerror = null;
        origImg.src = '';
      }
      if (curImg) {
        curImg.onload = null;
        curImg.onerror = null;
        curImg.src = '';
      }
      setOriginalImage(null);
      setCurrentImage(null);
      workingImageDataRef.current = null;
      originalImageDataRef.current = null;
      historyRef.current?.clear();
      historyRef.current = null;
      setHistoryMeta({ canUndo: false, canRedo: false, canReset: false });
      releaseRefineBgScratchBuffers();
    };
  }, [open, element.originalImageSrc, element.imageSrc, handleResetView]);

  const canvasW = currentImage ? currentImage.naturalWidth || currentImage.width || 300 : 300;
  const canvasH = currentImage ? currentImage.naturalHeight || currentImage.height || 150 : 150;

  // Render currentImage onto canvas once loaded and initialize working buffer & history
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !currentImage || !originalImage || !open) return;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(currentImage, 0, 0, canvas.width, canvas.height);

    const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
    workingImageDataRef.current = imgData;
    historyRef.current = new RefineHistoryStack(imgData.data);
    syncHistoryMeta();
  }, [currentImage, originalImage, open, syncHistoryMeta]);

  const getCanvasCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container || !currentImage) return { x: 0, y: 0 };

    const containerRect = container.getBoundingClientRect();
    const mouseXFromCenter = clientX - (containerRect.left + containerRect.width / 2);
    const mouseYFromCenter = clientY - (containerRect.top + containerRect.height / 2);

    const unscaledX = (mouseXFromCenter - pan.x) / scale;
    const unscaledY = (mouseYFromCenter - pan.y) / scale;

    const containerW = containerRect.width;
    const containerH = containerRect.height;
    const imgW = canvasW;
    const imgH = canvasH;

    let unscaledCanvasW = containerW * 0.9;
    let unscaledCanvasH = unscaledCanvasW * (imgH / imgW);

    if (unscaledCanvasH > containerH * 0.9) {
      unscaledCanvasH = containerH * 0.9;
      unscaledCanvasW = unscaledCanvasH * (imgW / imgH);
    }

    const x = ((unscaledX + unscaledCanvasW / 2) * imgW) / unscaledCanvasW;
    const y = ((unscaledY + unscaledCanvasH / 2) * imgH) / unscaledCanvasH;

    return { x, y };
  };

  const updateCursorOverlay = (clientX: number, clientY: number, visible: boolean) => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const cw = canvasRef.current?.clientWidth || 0;
    const fitRatio = cw > 0 && canvasW > 0 ? cw / canvasW : 1;
    setCursorPos({
      x: clientX - rect.left,
      y: clientY - rect.top,
      visible,
      fitRatio,
    });
  };

  const applyStrokeSegment = (startX: number, startY: number, endX: number, endY: number) => {
    if (tool !== 'erase' && tool !== 'restore' && tool !== 'defringe') return;
    const canvas = canvasRef.current;
    const working = workingImageDataRef.current;
    const orig = originalImageDataRef.current;
    if (!canvas || !working || !orig) return;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const dirtyRect = applyBrushSegment(
      { width: working.width, height: working.height, data: working.data },
      { width: orig.width, height: orig.height, data: orig.data },
      startX,
      startY,
      endX,
      endY,
      {
        tool,
        brushSize,
        hardness: brushHardness,
      },
    );

    if (dirtyRect) {
      strokeChangedRef.current = true;
      ctx.putImageData(working, 0, 0, dirtyRect.x, dirtyRect.y, dirtyRect.width, dirtyRect.height);
    }
  };

  const runMagicEraser = (startX: number, startY: number) => {
    const canvas = canvasRef.current;
    const working = workingImageDataRef.current;
    const orig = originalImageDataRef.current;
    if (!canvas || !working || !orig) return;

    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return;

    const res = applyMagicEraser(
      { width: working.width, height: working.height, data: working.data },
      { width: orig.width, height: orig.height, data: orig.data },
      startX,
      startY,
      {
        tolerance,
        contiguous: magicContiguous,
        featherEdge: magicFeather,
      },
    );

    if (res.erasedCount === 0 || !res.dirtyRect) {
      toast.info('هذه المنطقة شفافة بالفعل');
      return;
    }

    ctx.putImageData(
      working,
      0,
      0,
      res.dirtyRect.x,
      res.dirtyRect.y,
      res.dirtyRect.width,
      res.dirtyRect.height,
    );
    historyRef.current?.push(working.data);
    syncHistoryMeta();
    toast.success('تم مسح المنطقة اللونية');
  };

  const finishActiveInteraction = (e?: React.PointerEvent<HTMLDivElement>) => {
    if (
      e &&
      activePointerIdRef.current !== null &&
      e.currentTarget.hasPointerCapture?.(activePointerIdRef.current)
    ) {
      try {
        e.currentTarget.releasePointerCapture(activePointerIdRef.current);
      } catch {
        // ignore if already released
      }
    }
    activePointerIdRef.current = null;

    if (isPanning.current) {
      isPanning.current = false;
      setIsPanningActive(false);
      return;
    }

    if (isDrawing.current) {
      isDrawing.current = false;
      lastPos.current = null;
      if (strokeChangedRef.current && workingImageDataRef.current) {
        historyRef.current?.push(workingImageDataRef.current.data);
        syncHistoryMeta();
      }
      strokeChangedRef.current = false;
    }
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 && e.button !== 1) return;

    const isPan = tool === 'pan' || isSpacePressed || e.button === 1;
    if (isPan) {
      activePointerIdRef.current = e.pointerId;
      e.currentTarget.setPointerCapture?.(e.pointerId);
      isPanning.current = true;
      setIsPanningActive(true);
      panStart.current = { x: e.clientX - pan.x, y: e.clientY - pan.y };
      return;
    }

    if (tool === 'magic') {
      const { x, y } = getCanvasCoords(e.clientX, e.clientY);
      runMagicEraser(x, y);
      return;
    }

    activePointerIdRef.current = e.pointerId;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    isDrawing.current = true;
    strokeChangedRef.current = false;
    const { x, y } = getCanvasCoords(e.clientX, e.clientY);
    lastPos.current = { x, y };
    applyStrokeSegment(x, y, x, y);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    updateCursorOverlay(e.clientX, e.clientY, true);

    if (isPanning.current) {
      const nextPan = {
        x: e.clientX - panStart.current.x,
        y: e.clientY - panStart.current.y,
      };
      panRef.current = nextPan;
      setPan(nextPan);
      return;
    }

    if (!isDrawing.current || !lastPos.current) return;

    const { x, y } = getCanvasCoords(e.clientX, e.clientY);
    applyStrokeSegment(lastPos.current.x, lastPos.current.y, x, y);
    lastPos.current = { x, y };
  };

  const handleSave = async () => {
    // 🛡️ M3 من تدقيق 2026-10-08: `canvasRef.current` موجود دائماً بعد التركيب،
    // ولو أُغلق/فُتح الحوار بلا صورة محمّلة (أو فشل تحميلها) كان `toDataURL`
    // ينتج PNG فارغاً يُكتب فوق imageSrc للعنصر — فقدان صامت للصورة الأصلية.
    const canvas = canvasRef.current;
    if (!open || !canvas || !originalImage || saveInFlightRef.current) return;

    const attempt = ++saveAttemptRef.current;
    const session = getDocumentSession();
    const dialogSession = dialogSessionRef.current;
    const isActive = () => attempt === saveAttemptRef.current && session === getDocumentSession();
    saveInFlightRef.current = true;
    setIsSaving(true);
    try {
      // 🚀 بث ثنائي مباشر (Binary Streaming) إلى Go عبر uploadCanvasBlob لتفادي Base64 وHeap Bloat
      const uploadRes = await uploadCanvasBlob(canvas, 'image/png', undefined, 'refined.png');
      if (!isActive()) return;
      const localPath = uploadRes.imageSrc;
      // التحقق من نتيجة الحفظ — مسار فارغ كان يكتب imageSrc فارغاً على العنصر
      // مع رسالة نجاح كاذبة (إصلاح Bug#20)
      if (!localPath || !localPath.startsWith('/local-image/')) {
        throw new Error('Invalid path returned from uploadCanvasBlob');
      }
      const committed = await onSave(localPath, isActive);
      // A successful consumer may already have rerendered with this uploaded source.
      if (
        committed === false ||
        dialogSession !== dialogSessionRef.current ||
        session !== getDocumentSession() ||
        (!isActive() && latestSourceRef.current !== localPath)
      ) {
        return;
      }
      handleOpenChange(false);
      toast.success('تم حفظ التعديلات');
    } catch (err) {
      if (isActive()) {
        logger.error('Save failed:', err);
        toast.error(toErrorMessage(err, 'فشل حفظ التعديلات'));
      }
    } finally {
      if (attempt === saveAttemptRef.current) {
        saveInFlightRef.current = false;
        setIsSaving(false);
      }
    }
  };

  const isBrushTool = tool === 'erase' || tool === 'restore' || tool === 'defringe';
  const zoomPercent = Math.round(scale * 100);
  const effectiveOriginalSrc = element.originalImageSrc || element.imageSrc;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        className="sm:max-w-5xl w-[94vw] h-[88vh] flex flex-col p-0 gap-0 bg-card border border-border/80 dark:border-white/10 rounded-xl shadow-fluent-16 overflow-hidden fluent-specular"
        dir="rtl"
        showCloseButton={false}
      >
        <DialogHeader
          className="px-4 py-3 border-b border-border/40 shrink-0 flex flex-row items-center justify-between gap-3"
          onMouseEnter={() => setCursorPos((p) => ({ ...p, visible: false }))}
        >
          <div className="min-w-0">
            <DialogTitle className="text-sm font-bold">تعديل العزل يدوياً</DialogTitle>
            <DialogDescription className="text-xs text-muted-foreground mt-0.5">
              امسح أو استعد أجزاء الخلفية بدقة
            </DialogDescription>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={!originalImage}
              aria-pressed={isComparingOriginal}
              onPointerDown={startHoldCompare}
              title="اضغط مطولاً أو اضغط \ لمقارنة الأصل"
              className={cn(
                'h-8 px-2.5 text-xs font-semibold gap-1.5 rounded-md border-border/70 cursor-pointer select-none',
                isComparingOriginal &&
                  'bg-primary-action text-primary-foreground border-transparent',
              )}
            >
              <Eye className="w-3.5 h-3.5 shrink-0" weight="regular" />
              <span>مقارنة الأصل</span>
            </Button>
            <DialogCloseButton />
          </div>
        </DialogHeader>

        <div className="flex flex-1 min-h-0 overflow-hidden">
          {/* الأدوات - Sidebar */}
          <div
            className="w-60 border-e border-border/40 bg-muted/10 p-3.5 flex flex-col gap-4 shrink-0 overflow-y-auto custom-scrollbar"
            onMouseEnter={() => setCursorPos((p) => ({ ...p, visible: false }))}
          >
            <div className="space-y-1.5">
              <span className="text-xs font-bold text-muted-foreground block mb-1.5">الأداة</span>
              {TOOL_ITEMS.map((item) => {
                const IconComp = item.icon;
                const active = tool === item.id;
                return (
                  <Button
                    key={item.id}
                    type="button"
                    variant={active ? 'default' : 'outline'}
                    aria-pressed={active}
                    className={cn(
                      'w-full justify-between h-8 text-xs font-semibold cursor-pointer rounded-md px-2.5',
                      active
                        ? 'bg-primary-action hover:bg-primary-action-hover text-primary-foreground border-transparent'
                        : 'border-border/70 hover:bg-muted/60',
                    )}
                    onClick={() => setTool(item.id)}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <IconComp className="w-4 h-4 shrink-0" weight={active ? 'fill' : 'bold'} />
                      <span className="truncate">{item.label}</span>
                    </span>
                    <kbd
                      className={cn(
                        'text-micro font-mono px-1 py-0.5 rounded-sm leading-none',
                        active
                          ? 'bg-primary-foreground/20 text-primary-foreground'
                          : 'bg-muted text-muted-foreground',
                      )}
                      dir="ltr"
                    >
                      {item.shortcut}
                    </kbd>
                  </Button>
                );
              })}
            </div>

            {/* فحص نقاء العزل بخلفيات ملونة وقناع كشف الحواف */}
            <div className="space-y-2 bg-background p-3 rounded-md border border-border/40">
              <span className="text-xs font-bold text-foreground/80 block">خلفية المعاينة</span>
              <div className="grid grid-cols-5 gap-1.5">
                {[
                  {
                    id: 'checker' as const,
                    label: 'شفاف',
                    bg: `repeating-conic-gradient(${previewChecker()} 0% 25%, transparent 0% 50%)`,
                  },
                  { id: 'white' as const, label: 'أبيض', bg: previewWhite() },
                  { id: 'black' as const, label: 'أسود', bg: previewBlack() },
                  { id: 'blue' as const, label: 'أزرق', bg: previewBlue() },
                  {
                    id: 'overlay' as const,
                    label: 'قناع أحمر',
                    bg: previewOverlayMask(),
                  },
                ].map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    title={item.label}
                    aria-label={item.label}
                    aria-pressed={previewBg === item.id}
                    onClick={() => setPreviewBg(item.id)}
                    className={cn(
                      'h-7 rounded-md border border-border/60 transition-colors flex items-center justify-center cursor-pointer shadow-2xs focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
                      previewBg === item.id && 'ring-2 ring-primary border-primary font-bold',
                    )}
                    style={{
                      background: item.bg,
                      backgroundSize: item.id === 'checker' ? '8px 8px' : undefined,
                    }}
                  />
                ))}
              </div>
            </div>

            {isBrushTool && (
              <div className="bg-background p-3 rounded-md border border-border/40 space-y-3">
                <FluentSliderField
                  label="حجم الفرشاة"
                  value={brushSize}
                  min={BRUSH_MIN}
                  max={BRUSH_MAX}
                  unit="px"
                  onChange={setBrushSize}
                />
                <FluentSliderField
                  label="صلابة الفرشاة"
                  value={brushHardness}
                  min={0}
                  max={100}
                  unit="%"
                  defaultValue={75}
                  onChange={setBrushHardness}
                />
              </div>
            )}

            {tool === 'magic' && (
              <div className="bg-background p-3 rounded-md border border-border/40 space-y-3">
                <FluentSliderField
                  label="الفارق اللوني"
                  value={tolerance}
                  min={1}
                  max={100}
                  onChange={setTolerance}
                />
                <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/30">
                  <Label
                    htmlFor="refine-magic-contiguous"
                    className="text-xs font-medium text-foreground cursor-pointer"
                  >
                    منطقة متصلة فقط
                  </Label>
                  <Switch
                    id="refine-magic-contiguous"
                    checked={magicContiguous}
                    onCheckedChange={setMagicContiguous}
                  />
                </div>
                <div className="flex items-center justify-between gap-2 pt-2 border-t border-border/30">
                  <Label
                    htmlFor="refine-magic-feather"
                    className="text-xs font-medium text-foreground cursor-pointer"
                  >
                    تنعيم الحواف
                  </Label>
                  <Switch
                    id="refine-magic-feather"
                    checked={magicFeather}
                    onCheckedChange={setMagicFeather}
                  />
                </div>
              </div>
            )}

            <div className="space-y-2.5 pt-3 border-t border-border/40 mt-auto">
              {/* أدوات التكبير والتصغير والملاءمة */}
              <div className="flex items-center gap-1" dir="ltr">
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label="تصغير"
                  className="h-8 w-8 shrink-0 border-border/60 hover:bg-muted cursor-pointer"
                  disabled={scale <= REFINE_MIN_SCALE + 0.001}
                  onClick={() => applyZoom(scaleRef.current / 1.25)}
                  title="تصغير (-)"
                >
                  <MagnifyingGlassMinus className="text-muted-foreground w-4 h-4 shrink-0" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-label="نسبة التكبير الحالية"
                  className="h-8 flex-1 min-w-0 px-1 text-xs font-mono tabular-nums border-border/60 hover:bg-muted cursor-pointer"
                  onClick={handleResetView}
                  title="إعادة التكبير إلى 100% (0)"
                >
                  {zoomPercent}%
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label="تكبير"
                  className="h-8 w-8 shrink-0 border-border/60 hover:bg-muted cursor-pointer"
                  disabled={scale >= REFINE_MAX_SCALE - 0.001}
                  onClick={() => applyZoom(scaleRef.current * 1.25)}
                  title="تكبير (+)"
                >
                  <MagnifyingGlassPlus className="text-muted-foreground w-4 h-4 shrink-0" />
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label="ملاءمة العرض"
                  className="h-8 w-8 shrink-0 border-border/60 hover:bg-muted cursor-pointer"
                  onClick={handleResetView}
                  title="ملاءمة العرض (0)"
                >
                  <ArrowsInLineHorizontal className="text-muted-foreground w-4 h-4 shrink-0" />
                </Button>
              </div>

              {/* تراجع / إعادة */}
              <div className="grid grid-cols-2 gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  className="h-8 text-xs font-semibold gap-1.5 border-border/60 hover:bg-muted cursor-pointer"
                  onClick={handleUndo}
                  disabled={!historyMeta.canUndo}
                  title="تراجع (Ctrl+Z)"
                >
                  <ArrowUUpLeft className="w-3.5 h-3.5 shrink-0" />
                  <span>تراجع</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="h-8 text-xs font-semibold gap-1.5 border-border/60 hover:bg-muted cursor-pointer"
                  onClick={handleRedo}
                  disabled={!historyMeta.canRedo}
                  title="إعادة (Ctrl+Y)"
                >
                  <ArrowUUpRight className="w-3.5 h-3.5 shrink-0" />
                  <span>إعادة</span>
                </Button>
              </div>

              {historyMeta.canReset && (
                <Button
                  type="button"
                  variant="outline"
                  className="w-full h-8 text-xs font-semibold gap-1.5 border-border/60 text-muted-foreground hover:text-foreground hover:bg-muted cursor-pointer"
                  onClick={handleResetEdits}
                >
                  <ArrowCounterClockwise className="w-3.5 h-3.5 shrink-0" />
                  <span>إعادة التعيين</span>
                </Button>
              )}
            </div>
          </div>

          {/* مساحة الرسم - Main Canvas Area */}
          <div
            ref={containerRef}
            role="presentation"
            className="flex-1 bg-black/5 dark:bg-white/5 relative overflow-hidden select-none flex items-center justify-center touch-none"
            style={{
              backgroundImage: `radial-gradient(circle, ${previewChecker()} 1px, transparent 1px)`,
              backgroundSize: '20px 20px',
              cursor:
                tool === 'pan' || isSpacePressed
                  ? isPanningActive
                    ? 'grabbing'
                    : 'grab'
                  : 'crosshair',
            }}
            onPointerEnter={(e) => updateCursorOverlay(e.clientX, e.clientY, true)}
            onPointerLeave={() => {
              if (!isDrawing.current && !isPanning.current) {
                setCursorPos((p) => ({ ...p, visible: false }));
              }
            }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={finishActiveInteraction}
            onPointerCancel={finishActiveInteraction}
          >
            {/* مؤشر الفرشاة المزدوج (الحجم الخارجي + دائرة الصلابة الداخلية) */}
            {cursorPos.visible && isBrushTool && !isSpacePressed && (
              <div
                aria-hidden="true"
                className={cn(
                  'absolute pointer-events-none rounded-full border border-foreground/85 shadow-sm z-10 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center',
                  tool === 'erase' && 'bg-destructive/15',
                  tool === 'defringe' && 'bg-primary/15',
                  tool === 'restore' && 'bg-success/15',
                )}
                style={{
                  left: cursorPos.x,
                  top: cursorPos.y,
                  width: Math.max(6, brushSize * (cursorPos.fitRatio ?? 1) * scale),
                  height: Math.max(6, brushSize * (cursorPos.fitRatio ?? 1) * scale),
                }}
              >
                {brushHardness < 95 && (
                  <div
                    className="rounded-full border border-dashed border-foreground/60 pointer-events-none"
                    style={{
                      width: `${Math.max(10, brushHardness)}%`,
                      height: `${Math.max(10, brushHardness)}%`,
                    }}
                  />
                )}
              </div>
            )}

            {/* حاوية المعاينة والتكبير */}
            <div
              className="relative shadow-fluent-8 shadow-black/20 transition-transform duration-75 ease-out overflow-hidden"
              style={{
                transform: `translate(${pan.x}px, ${pan.y}px) scale(${scale})`,
                transformOrigin: 'center center',
                backgroundImage:
                  previewBg === 'checker'
                    ? `repeating-conic-gradient(${previewChecker()} 0% 25%, transparent 0% 50%)`
                    : undefined,
                backgroundColor:
                  previewBg === 'white'
                    ? previewWhite()
                    : previewBg === 'black'
                      ? previewBlack()
                      : previewBg === 'blue'
                        ? previewBlue()
                        : undefined,
                backgroundSize: '20px 20px',
                backgroundPosition: '0 0, 10px 10px',
                pointerEvents: 'none',
                maxWidth: '90%',
                maxHeight: '90%',
                aspectRatio: currentImage ? `${canvasW} / ${canvasH}` : 'auto',
              }}
            >
              {/* طبقة الأصل السفلية للمقارنة السريعة أو وضع قناع كشف الحواف الأحمر */}
              {(isComparingOriginal || previewBg === 'overlay') && effectiveOriginalSrc && (
                <img
                  src={effectiveOriginalSrc}
                  alt=""
                  aria-hidden="true"
                  draggable={false}
                  className="absolute inset-0 w-full h-full object-fill pointer-events-none select-none"
                />
              )}

              {previewBg === 'overlay' && !isComparingOriginal && (
                <div
                  aria-hidden="true"
                  className="absolute inset-0 pointer-events-none"
                  style={{ backgroundColor: previewOverlayMask() }}
                />
              )}

              <canvas
                ref={canvasRef}
                width={canvasW}
                height={canvasH}
                className={cn(
                  'relative w-full h-full block object-contain transition-opacity duration-100',
                  isComparingOriginal && 'opacity-0',
                )}
              />
            </div>
          </div>
        </div>

        <DialogFooter
          className="px-4 py-3 border-t border-border/40 bg-card shrink-0 flex flex-row items-center justify-between sm:justify-between gap-3"
          onMouseEnter={() => setCursorPos((p) => ({ ...p, visible: false }))}
        >
          <span className="text-micro text-muted-foreground hidden sm:inline-block truncate">
            [ / ] حجم الفرشاة · Space تحريك · Ctrl+Z تراجع · \ مقارنة الأصل
          </span>
          <div className="flex items-center gap-2 ms-auto">
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
              className="text-xs font-semibold h-8 px-4 rounded-md"
            >
              إلغاء
            </Button>
            <Button
              type="button"
              onClick={handleSave}
              disabled={isSaving || !originalImage}
              className="text-xs font-semibold h-8 px-5 rounded-md shadow-xs bg-primary-action hover:bg-primary-action-hover text-primary-foreground gap-1.5"
            >
              {isSaving ? (
                <>
                  <Spinner className="w-3.5 h-3.5" size={14} />
                  <span>جاري الحفظ ...</span>
                </>
              ) : (
                <>
                  <FloppyDisk className="w-3.5 h-3.5 shrink-0" weight="bold" />
                  <span>حفظ</span>
                </>
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
