import { useRef, useState, useEffect, useLayoutEffect, useMemo, useCallback } from 'react';
import { Cropper } from 'react-cropper';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';

import { getPhotoDimensions } from '@/components/editor/panels/collage/collage-grid-math';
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
  ArrowClockwise,
  ArrowCounterClockwise,
  ArrowsLeftRight,
  FlipHorizontal,
  FlipVertical,
  GridFour,
  MagnifyingGlassMinus,
  MagnifyingGlassPlus,
  Sparkle,
  Warning,
} from '@/components/ui/icons';
import { Label } from '@/components/ui/label';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import {
  computeCropOutputMetrics,
  invertAspectRatio,
  isAspectRatioClose,
  normalizeQuarterRotation,
} from '@/lib/canvas/crop-math';
import { pxToMm } from '@/lib/canvas/units';
import { useEditorStore } from '@/lib/editor-store';
import { getDocumentSession } from '@/lib/io/document-session';
import { uploadCanvasBlob } from '@/lib/io/media-upload';
import { getEffectiveDpi } from '@/lib/templates';
import { cn } from '@/lib/utils';
import { wailsIsDesktop } from '@/lib/wails-env';

import type { PhotoGridType } from '@/components/editor/panels/collage/collage-grid-math';
import type { PhysicalDimensionsMm } from '@/lib/canvas/crop-math';
import type { ReactCropperElement } from 'react-cropper';

import 'cropperjs/dist/cropper.css';

interface CropDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  imageSrc: string;
  originalImageSrc?: string;
  targetAspect?: number;
  targetAspectLabel?: string;
  targetPhysicalMm?: PhysicalDimensionsMm;
  onCropSave: (
    croppedBase64: string,
    dims?: { width: number; height: number },
    isActive?: () => boolean,
  ) => void | boolean | Promise<void | boolean>;
}

const ID_PHOTO_PRESET_TYPES: PhotoGridType[] = [
  'iq-national-id',
  'iq-civil-id',
  'iq-general-id',
  'iq-transactions',
  'us-visa',
];

const GENERAL_ASPECT_OPTIONS: { label: string; value: number | undefined }[] = [
  { label: 'حر', value: undefined },
  { label: '1:1 مربع', value: 1 },
  { label: '2:3 طباعة', value: 2 / 3 },
  { label: '3:4 طولي', value: 3 / 4 },
  { label: '4:3 عرضي', value: 4 / 3 },
  { label: '16:9 عريض', value: 16 / 9 },
];

function isInteractiveTarget(target: HTMLElement | null): boolean {
  return (
    target?.tagName === 'INPUT' ||
    target?.tagName === 'TEXTAREA' ||
    target?.tagName === 'SELECT' ||
    Boolean(target?.isContentEditable) ||
    Boolean(target?.closest?.('button, a, [role="combobox"], [role="slider"], [role="switch"]'))
  );
}

export function CropDialog({
  open,
  onOpenChange,
  imageSrc,
  originalImageSrc,
  targetAspect,
  targetAspectLabel,
  targetPhysicalMm,
  onCropSave,
}: CropDialogProps) {
  const { mode, template, canvasWidth, canvasHeight, storedDpi } = useEditorStore(
    useShallow((state) => ({
      mode: state.mode,
      template: state.template,
      canvasWidth: state.canvasWidth,
      canvasHeight: state.canvasHeight,
      storedDpi: state.printSettings.dpi || 300,
    })),
  );
  const cropperRef = useRef<ReactCropperElement>(null);

  const effectiveDpi = useMemo(
    () => getEffectiveDpi(canvasWidth, canvasHeight, storedDpi),
    [canvasWidth, canvasHeight, storedDpi],
  );

  // تحديد نسبة العرض إلى الارتفاع الافتراضية والأبعاد الملموسة (من الخلية أو القالب النشط)
  const activeTemplate = mode === 'single' ? template : null;
  const defaultAspect = useMemo(() => {
    if (targetAspect !== undefined && Number.isFinite(targetAspect) && targetAspect > 0) {
      return targetAspect;
    }
    if (activeTemplate && activeTemplate.width > 0 && activeTemplate.height > 0) {
      return activeTemplate.width / activeTemplate.height;
    }
    return undefined;
  }, [targetAspect, activeTemplate]);

  const defaultPhysicalMm = useMemo<PhysicalDimensionsMm | undefined>(() => {
    if (
      targetPhysicalMm &&
      Number.isFinite(targetPhysicalMm.wMM) &&
      Number.isFinite(targetPhysicalMm.hMM) &&
      targetPhysicalMm.wMM > 0 &&
      targetPhysicalMm.hMM > 0
    ) {
      return targetPhysicalMm;
    }
    if (activeTemplate && activeTemplate.width > 0 && activeTemplate.height > 0) {
      const wMM = pxToMm(activeTemplate.width, effectiveDpi);
      const hMM = pxToMm(activeTemplate.height, effectiveDpi);
      if (Number.isFinite(wMM) && Number.isFinite(hMM) && wMM > 0 && hMM > 0) {
        return { wMM, hMM };
      }
    }
    return undefined;
  }, [targetPhysicalMm, activeTemplate, effectiveDpi]);

  const idPresets = useMemo(
    () =>
      ID_PHOTO_PRESET_TYPES.map((type) => {
        const dims = getPhotoDimensions(type);
        return {
          type,
          label: dims.label,
          sizeTag: `${dims.wMM}×${dims.hMM}`,
          aspect: dims.wMM / dims.hMM,
          physicalMm: { wMM: dims.wMM, hMM: dims.hMM },
        };
      }),
    [],
  );

  const [aspect, setAspect] = useState<number | undefined>(defaultAspect);
  const [activePhysicalMm, setActivePhysicalMm] = useState<PhysicalDimensionsMm | undefined>(
    defaultPhysicalMm,
  );
  const [currentSrc, setCurrentSrc] = useState(imageSrc);
  const [straightenAngle, setStraightenAngle] = useState(0);
  const [baseRotation, setBaseRotation] = useState<0 | 90 | 180 | 270>(0);
  const [flipX, setFlipX] = useState<1 | -1>(1);
  const [flipY, setFlipY] = useState<1 | -1>(1);
  const [showGuides, setShowGuides] = useState(true);
  const [cropBoxSize, setCropBoxSize] = useState<{ width: number; height: number } | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  const saveAttemptRef = useRef(0);
  const saveInFlightRef = useRef(false);
  const dialogSessionRef = useRef(0);
  const latestSourceRef = useRef(imageSrc);

  useLayoutEffect(() => {
    latestSourceRef.current = imageSrc;
  }, [imageSrc]);

  useEffect(() => {
    dialogSessionRef.current += 1;
    return () => {
      dialogSessionRef.current += 1;
    };
  }, [open]);

  // إعادة ضبط الحالة عند فتح النافذة أو تغيير الصورة
  useEffect(() => {
    saveAttemptRef.current += 1;
    saveInFlightRef.current = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsSaving(false);
    if (open) {
      setAspect(defaultAspect);
      setActivePhysicalMm(defaultPhysicalMm);
      setCurrentSrc(imageSrc);
      setStraightenAngle(0);
      setBaseRotation(0);
      setFlipX(1);
      setFlipY(1);
      setCropBoxSize(null);
    }
    return () => {
      saveAttemptRef.current += 1;
      saveInFlightRef.current = false;
    };
  }, [open, imageSrc, originalImageSrc, defaultAspect, defaultPhysicalMm]);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) {
        dialogSessionRef.current += 1;
        saveAttemptRef.current += 1;
        saveInFlightRef.current = false;
        setIsSaving(false);
      }
      onOpenChange(next);
    },
    [onOpenChange],
  );

  const handleRestoreOriginal = useCallback(() => {
    if (!originalImageSrc) return;
    setCurrentSrc(originalImageSrc);
    setStraightenAngle(0);
    setBaseRotation(0);
    setFlipX(1);
    setFlipY(1);
    const cropper = cropperRef.current?.cropper;
    cropper?.reset?.();
    cropper?.rotateTo?.(0);
    cropper?.scaleX?.(1);
    cropper?.scaleY?.(1);
  }, [originalImageSrc]);

  const handleResetCrop = useCallback(() => {
    const cropper = cropperRef.current?.cropper;
    cropper?.reset?.();
    cropper?.rotateTo?.(0);
    cropper?.scaleX?.(1);
    cropper?.scaleY?.(1);
    setAspect(defaultAspect);
    setActivePhysicalMm(defaultPhysicalMm);
    setStraightenAngle(0);
    setBaseRotation(0);
    setFlipX(1);
    setFlipY(1);
  }, [defaultAspect, defaultPhysicalMm]);

  const handleStraightenChange = useCallback(
    (angle: number) => {
      setStraightenAngle(angle);
      const cropper = cropperRef.current?.cropper;
      cropper?.rotateTo?.(baseRotation + angle);
    },
    [baseRotation],
  );

  const handleRotate = useCallback(
    (delta: 90 | -90) => {
      const nextBase = normalizeQuarterRotation(baseRotation + delta);
      setBaseRotation(nextBase);
      const cropper = cropperRef.current?.cropper;
      cropper?.rotateTo?.(nextBase + straightenAngle);
    },
    [baseRotation, straightenAngle],
  );

  const handleFlipX = useCallback(() => {
    const next: 1 | -1 = flipX === 1 ? -1 : 1;
    setFlipX(next);
    const cropper = cropperRef.current?.cropper;
    cropper?.scaleX?.(next);
  }, [flipX]);

  const handleFlipY = useCallback(() => {
    const next: 1 | -1 = flipY === 1 ? -1 : 1;
    setFlipY(next);
    const cropper = cropperRef.current?.cropper;
    cropper?.scaleY?.(next);
  }, [flipY]);

  const handleZoom = useCallback((factor: number) => {
    const cropper = cropperRef.current?.cropper;
    cropper?.zoom?.(factor);
  }, []);

  const handleSwapOrientation = useCallback(() => {
    if (aspect === undefined || Math.abs(aspect - 1) <= 0.001) return;
    setAspect(invertAspectRatio(aspect));
    setActivePhysicalMm((prev) => (prev ? { wMM: prev.hMM, hMM: prev.wMM } : undefined));
  }, [aspect]);

  // تحديث نسبة أبعاد المربع يدوياً في كروبرجي إس عند تغير الخيار في واجهة React
  useEffect(() => {
    const cropper = cropperRef.current?.cropper;
    cropper?.setAspectRatio?.(aspect === undefined ? NaN : aspect);
  }, [aspect]);

  const handleCrop = useCallback(async () => {
    if (!open || saveInFlightRef.current) return;
    const cropper = cropperRef.current?.cropper;
    if (!cropper) return;

    const croppedCanvas = cropper.getCroppedCanvas({
      imageSmoothingEnabled: true,
      imageSmoothingQuality: 'high',
    });
    if (croppedCanvas && croppedCanvas.width > 0 && croppedCanvas.height > 0) {
      const attempt = ++saveAttemptRef.current;
      const session = getDocumentSession();
      const dialogSession = dialogSessionRef.current;
      const isActive = () => attempt === saveAttemptRef.current && session === getDocumentSession();
      saveInFlightRef.current = true;
      setIsSaving(true);
      try {
        let finalPath = '';
        if (wailsIsDesktop()) {
          const uploadRes = await uploadCanvasBlob(
            croppedCanvas,
            'image/png',
            undefined,
            'cropped.png',
          );
          if (uploadRes?.imageSrc) {
            finalPath = uploadRes.imageSrc;
          }
        }
        if (!isActive()) return;
        if (!finalPath) {
          finalPath = croppedCanvas.toDataURL();
        }
        const committed = await onCropSave(
          finalPath,
          { width: croppedCanvas.width, height: croppedCanvas.height },
          isActive,
        );
        // The consumer can rerender with our saved source before its promise resolves.
        // That invalidates the precommit attempt, not this dialog's successful completion.
        if (
          committed !== false &&
          dialogSession === dialogSessionRef.current &&
          session === getDocumentSession() &&
          (isActive() || latestSourceRef.current === finalPath)
        ) {
          handleOpenChange(false);
        }
      } catch {
        if (isActive()) toast.error('فشل حفظ الصورة المقصوصة');
      } finally {
        if (attempt === saveAttemptRef.current) {
          saveInFlightRef.current = false;
          setIsSaving(false);
        }
      }
    } else {
      toast.error('حدد منطقة قص صالحة');
    }
  }, [open, onCropSave, handleOpenChange]);

  const shortcutHandlersRef = useRef({
    handleCrop,
    handleRotate,
    handleFlipX,
    handleFlipY,
    handleZoom,
    handleResetCrop,
  });

  useLayoutEffect(() => {
    shortcutHandlersRef.current = {
      handleCrop,
      handleRotate,
      handleFlipX,
      handleFlipY,
      handleZoom,
      handleResetCrop,
    };
  }, [handleCrop, handleRotate, handleFlipX, handleFlipY, handleZoom, handleResetCrop]);

  useEffect(() => {
    if (!open) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (e.ctrlKey || e.metaKey || e.altKey || isInteractiveTarget(target)) {
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        void shortcutHandlersRef.current.handleCrop();
        return;
      }

      const lower = e.key.toLowerCase();
      if (lower === 'r') {
        e.preventDefault();
        e.stopPropagation();
        shortcutHandlersRef.current.handleRotate(e.shiftKey ? -90 : 90);
        return;
      }

      if (lower === 'h') {
        e.preventDefault();
        e.stopPropagation();
        shortcutHandlersRef.current.handleFlipX();
        return;
      }

      if (lower === 'v') {
        e.preventDefault();
        e.stopPropagation();
        shortcutHandlersRef.current.handleFlipY();
        return;
      }

      if (lower === 'g') {
        e.preventDefault();
        e.stopPropagation();
        setShowGuides((prev) => !prev);
        return;
      }

      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        e.stopPropagation();
        shortcutHandlersRef.current.handleZoom(0.1);
        return;
      }

      if (e.key === '-') {
        e.preventDefault();
        e.stopPropagation();
        shortcutHandlersRef.current.handleZoom(-0.1);
        return;
      }

      if (e.key === '0') {
        e.preventDefault();
        e.stopPropagation();
        shortcutHandlersRef.current.handleResetCrop();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const outputMetrics = useMemo(
    () =>
      cropBoxSize
        ? computeCropOutputMetrics(
            cropBoxSize.width,
            cropBoxSize.height,
            effectiveDpi,
            activePhysicalMm,
          )
        : null,
    [cropBoxSize, effectiveDpi, activePhysicalMm],
  );

  const canSwapOrientation = aspect !== undefined && Math.abs(aspect - 1) > 0.001;
  const contextPresetLabel =
    targetAspectLabel || `أبعاد القالب (${activeTemplate?.name.split(' · ')[1] || 'القياسية'})`;

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="sm:max-w-[1180px] w-[92vw] h-[86vh] max-h-[90vh] overflow-hidden flex flex-col rounded-xl border border-border bg-card p-5 sm:p-6 shadow-fluent-16 transition-colors duration-150 fluent-specular"
        dir="rtl"
      >
        {/* هيدر النافذة */}
        <DialogHeader className="pb-2.5 border-b border-border/40 flex flex-row items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="min-w-0">
              <DialogTitle className="text-base font-bold text-foreground truncate">
                قص وتدوير الصورة
              </DialogTitle>
              <DialogDescription className="sr-only">
                قص الصورة وتعديل الأبعاد وزاوية التدوير والقلب
              </DialogDescription>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {outputMetrics && (
              <div
                className="hidden sm:flex items-center gap-2 text-xs px-2.5 py-1 rounded-md bg-muted/60 border border-border/50 text-foreground font-mono tabular-nums"
                dir="ltr"
              >
                <span>
                  {outputMetrics.widthPx} × {outputMetrics.heightPx} px
                </span>
                <span className="text-muted-foreground">·</span>
                <span className="text-muted-foreground">
                  {outputMetrics.widthMm.toFixed(1)} × {outputMetrics.heightMm.toFixed(1)} mm
                </span>
                {outputMetrics.effectivePrintDpi !== null && (
                  <>
                    <span className="text-muted-foreground">·</span>
                    <span>{outputMetrics.effectivePrintDpi} DPI</span>
                  </>
                )}
              </div>
            )}
            {outputMetrics?.isLowResolution && (
              <span className="inline-flex items-center gap-1 text-mini font-semibold px-2 py-1 rounded-md bg-warning text-warning-foreground">
                <Warning className="w-3.5 h-3.5 shrink-0" weight="bold" />
                <span>دقة منخفضة للطباعة</span>
              </span>
            )}
            <DialogCloseButton />
          </div>
        </DialogHeader>

        {/* محتوى النافذة الرئيسي */}
        <div className="flex-1 overflow-hidden flex flex-col md:flex-row gap-3 py-1.5 min-h-0 md:h-full">
          {/* منطقة الكانفس الخاصة بالقص */}
          <div
            className={cn(
              'flex-1 bg-muted rounded-md overflow-hidden flex items-center justify-center h-64 sm:h-72 md:h-full min-h-0 border border-border/40 relative shadow-inner p-1.5',
              !showGuides && '[&_.cropper-dashed]:opacity-0 [&_.cropper-center]:opacity-0',
            )}
          >
            {open && (
              <Cropper
                src={currentSrc}
                style={{ height: '100%', width: '100%', minHeight: '100%' }}
                className="h-full w-full"
                aspectRatio={aspect}
                guides={true}
                ref={cropperRef}
                viewMode={1}
                background={false}
                responsive={true}
                autoCropArea={0.95}
                checkOrientation={false}
                crop={(event) => {
                  const detail = (
                    event as CustomEvent<{ width?: number; height?: number }> | undefined
                  )?.detail;
                  if (!detail) return;
                  const nextW = detail.width ?? 0;
                  const nextH = detail.height ?? 0;
                  if (
                    !Number.isFinite(nextW) ||
                    !Number.isFinite(nextH) ||
                    nextW <= 0 ||
                    nextH <= 0
                  ) {
                    return;
                  }
                  const rw = Math.round(nextW);
                  const rh = Math.round(nextH);
                  setCropBoxSize((prev) =>
                    prev && Math.round(prev.width) === rw && Math.round(prev.height) === rh
                      ? prev
                      : { width: nextW, height: nextH },
                  );
                }}
              />
            )}
          </div>

          {/* لوحة التحكم الجانبية */}
          <div className="w-full md:w-64 flex flex-col gap-3 shrink-0 bg-card/60 dark:bg-card/40 p-3 rounded-md border border-border/40 overflow-y-auto custom-scrollbar h-auto md:h-full min-h-0 max-h-[40vh] md:max-h-none fluent-specular">
            {/* 1. أدوات التدوير والقلب والتكبير */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <Label id="crop-controls-label" className="text-xs font-bold text-foreground/90">
                  التدوير والقلب والعرض
                </Label>
                {baseRotation !== 0 && (
                  <span className="text-micro font-mono text-primary" dir="ltr">
                    {baseRotation}°
                  </span>
                )}
              </div>

              <div
                role="group"
                aria-labelledby="crop-controls-label"
                className="grid grid-cols-3 gap-1 p-1 bg-muted/40 dark:bg-muted/20 rounded-md border border-border/30"
              >
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label="تدوير 90°"
                      className="h-8 w-full rounded-md hover:bg-accent/60 cursor-pointer flex items-center justify-center"
                      onClick={() => handleRotate(90)}
                    >
                      <ArrowClockwise className="text-primary w-4 h-4 shrink-0" weight="bold" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">تدوير +90° (R)</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label="تدوير -90°"
                      className="h-8 w-full rounded-md hover:bg-accent/60 cursor-pointer flex items-center justify-center"
                      onClick={() => handleRotate(-90)}
                    >
                      <ArrowCounterClockwise
                        className="text-primary w-4 h-4 shrink-0"
                        weight="bold"
                      />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">تدوير -90° (Shift+R)</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label="قلب أفقي"
                      aria-pressed={flipX === -1}
                      className={cn(
                        'h-8 w-full rounded-md hover:bg-accent/60 cursor-pointer flex items-center justify-center',
                        flipX === -1 && 'bg-primary/15 text-primary',
                      )}
                      onClick={handleFlipX}
                    >
                      <FlipHorizontal className="w-4 h-4 shrink-0" weight="bold" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">قلب أفقي (H)</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label="قلب عمودي"
                      aria-pressed={flipY === -1}
                      className={cn(
                        'h-8 w-full rounded-md hover:bg-accent/60 cursor-pointer flex items-center justify-center',
                        flipY === -1 && 'bg-primary/15 text-primary',
                      )}
                      onClick={handleFlipY}
                    >
                      <FlipVertical className="w-4 h-4 shrink-0" weight="bold" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">قلب عمودي (V)</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label="تكبير"
                      className="h-8 w-full rounded-md hover:bg-accent/60 cursor-pointer flex items-center justify-center"
                      onClick={() => handleZoom(0.1)}
                    >
                      <MagnifyingGlassPlus className="text-foreground/80 w-4 h-4 shrink-0" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">تكبير (+)</TooltipContent>
                </Tooltip>

                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      aria-label="تصغير"
                      className="h-8 w-full rounded-md hover:bg-accent/60 cursor-pointer flex items-center justify-center"
                      onClick={() => handleZoom(-0.1)}
                    >
                      <MagnifyingGlassMinus className="text-foreground/80 w-4 h-4 shrink-0" />
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">تصغير (-)</TooltipContent>
                </Tooltip>
              </div>

              <Button
                type="button"
                variant="outline"
                size="sm"
                aria-pressed={showGuides}
                onClick={() => setShowGuides((prev) => !prev)}
                className={cn(
                  'w-full h-8 text-xs font-semibold rounded-md cursor-pointer flex items-center justify-center gap-1.5 border-border/70',
                  showGuides && 'border-primary/45 bg-primary/10 text-primary',
                )}
              >
                <GridFour
                  className="w-3.5 h-3.5 shrink-0"
                  weight={showGuides ? 'fill' : 'regular'}
                />
                <span>شبكة التثليث</span>
              </Button>
            </div>

            {/* 1.5 ضبط استقامة الزوايا الدقيقة */}
            <div className="bg-muted/20 p-2.5 rounded-md border border-border/40">
              <FluentSliderField
                label="استقامة الزاوية"
                value={straightenAngle}
                min={-45}
                max={45}
                step={0.5}
                defaultValue={0}
                valueFormatter={(val) => (val > 0 ? `+${val}°` : `${val}°`)}
                onChange={handleStraightenChange}
              />
            </div>

            {/* 2. مقاسات صور الهوية والتأشيرات القياسية */}
            <div className="space-y-1.5">
              <Label id="crop-id-presets-label" className="text-xs font-bold text-foreground/90">
                مقاسات الهوية والطباعة
              </Label>
              <div
                role="group"
                aria-labelledby="crop-id-presets-label"
                className="grid grid-cols-1 gap-1"
              >
                {idPresets.map((preset) => {
                  const isSelected =
                    isAspectRatioClose(aspect, preset.aspect) &&
                    activePhysicalMm?.wMM === preset.physicalMm.wMM &&
                    activePhysicalMm?.hMM === preset.physicalMm.hMM;
                  return (
                    <Button
                      key={preset.type}
                      type="button"
                      variant={isSelected ? 'default' : 'outline'}
                      size="sm"
                      aria-pressed={isSelected}
                      className={cn(
                        'h-8 w-full rounded-md text-xs font-semibold justify-between px-2.5 cursor-pointer transition-colors border-border/70',
                        isSelected
                          ? 'bg-primary-action hover:bg-primary-action-hover text-primary-foreground border-transparent shadow-2xs'
                          : 'hover:bg-accent/60 text-foreground/85',
                      )}
                      onClick={() => {
                        setAspect(preset.aspect);
                        setActivePhysicalMm(preset.physicalMm);
                      }}
                    >
                      <span className="truncate">{preset.label}</span>
                      <span
                        className={cn(
                          'text-micro font-mono shrink-0',
                          isSelected ? 'text-primary-foreground/90' : 'text-muted-foreground',
                        )}
                        dir="ltr"
                      >
                        {preset.sizeTag} mm
                      </span>
                    </Button>
                  );
                })}
              </div>
            </div>

            {/* 3. نسب الأبعاد العامة والقالب */}
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <Label id="crop-aspect-label" className="text-xs font-bold text-foreground/90">
                  نسبة الأبعاد
                </Label>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={!canSwapOrientation}
                  onClick={handleSwapOrientation}
                  title="تبديل الطول والعرض"
                  className="coarse-touch-target h-7 px-2 text-micro font-semibold text-primary hover:bg-primary/10 gap-1 rounded-md cursor-pointer disabled:opacity-40"
                >
                  <ArrowsLeftRight className="w-3 h-3 shrink-0" />
                  <span>عكس الاتجاه</span>
                </Button>
              </div>

              <div
                role="group"
                aria-labelledby="crop-aspect-label"
                className="grid grid-cols-2 gap-1.5"
              >
                {GENERAL_ASPECT_OPTIONS.map((opt) => {
                  const isSelected =
                    opt.value === undefined
                      ? aspect === undefined
                      : isAspectRatioClose(aspect, opt.value) && !activePhysicalMm;
                  return (
                    <Button
                      key={opt.label}
                      type="button"
                      variant={isSelected ? 'default' : 'outline'}
                      size="sm"
                      aria-pressed={isSelected}
                      className={cn(
                        'text-xs h-8 rounded-md cursor-pointer font-semibold transition-colors border-border/80',
                        isSelected
                          ? 'bg-primary-action hover:bg-primary-action-hover text-primary-foreground border-transparent shadow-2xs'
                          : 'hover:bg-accent/60 text-foreground/80',
                      )}
                      onClick={() => {
                        setAspect(opt.value);
                        setActivePhysicalMm(undefined);
                      }}
                    >
                      {opt.label}
                    </Button>
                  );
                })}

                {defaultAspect !== undefined && (
                  <Button
                    type="button"
                    variant={isAspectRatioClose(aspect, defaultAspect) ? 'default' : 'outline'}
                    size="sm"
                    aria-pressed={isAspectRatioClose(aspect, defaultAspect)}
                    className={cn(
                      'text-xs h-8 col-span-2 font-semibold rounded-md border-primary/40 cursor-pointer flex items-center justify-center gap-1.5 transition-colors mt-0.5',
                      isAspectRatioClose(aspect, defaultAspect)
                        ? 'bg-primary-action hover:bg-primary-action-hover text-primary-foreground border-transparent shadow-2xs'
                        : 'hover:bg-primary/10 text-primary border-primary/30',
                    )}
                    onClick={() => {
                      setAspect(defaultAspect);
                      setActivePhysicalMm(defaultPhysicalMm);
                    }}
                  >
                    <Sparkle className="w-3.5 h-3.5 shrink-0" weight="fill" />
                    <span className="truncate">{contextPresetLabel}</span>
                  </Button>
                )}
              </div>
            </div>

            {/* 4. إرجاع وضبط */}
            <div className="space-y-2 pt-2 border-t border-border/30 mt-auto">
              <Label id="crop-reset-label" className="text-xs font-bold text-foreground/90 block">
                الضبط والإرجاع
              </Label>

              <div
                role="group"
                aria-labelledby="crop-reset-label"
                className="grid grid-cols-1 gap-1.5"
              >
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="text-xs h-8 rounded-md cursor-pointer flex items-center justify-center gap-2 w-full text-foreground/90 border-border/80 hover:bg-accent/60 font-medium"
                  onClick={handleResetCrop}
                  title="إعادة ضبط القص والتدوير (0)"
                >
                  <ArrowCounterClockwise className="text-primary w-3.5 h-3.5 shrink-0" />
                  <span>إعادة ضبط</span>
                </Button>

                {originalImageSrc && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="text-xs h-8 rounded-md cursor-pointer flex items-center justify-center gap-2 w-full text-primary border-primary/30 hover:border-primary/50 hover:bg-primary/10 font-semibold"
                    onClick={handleRestoreOriginal}
                    title="استعادة الصورة الأصلية"
                  >
                    <ArrowCounterClockwise className="w-3.5 h-3.5 shrink-0" />
                    <span>استعادة الأصل</span>
                  </Button>
                )}
              </div>
            </div>
          </div>
        </div>

        {/* فوتر النافذة */}
        <DialogFooter className="gap-2 border-t border-border/40 pt-3 flex flex-row items-center justify-between sm:justify-between shrink-0">
          <span className="text-micro text-muted-foreground hidden sm:inline-block truncate">
            R تدوير · H/V قلب · G شبكة · Enter تطبيق
          </span>
          <div className="flex items-center gap-2 ms-auto">
            <Button
              type="button"
              variant="outline"
              onClick={() => handleOpenChange(false)}
              className="rounded-md h-8 px-4 text-xs font-semibold cursor-pointer"
            >
              إلغاء
            </Button>
            <Button
              type="button"
              onClick={() => void handleCrop()}
              disabled={isSaving}
              className="rounded-md h-8 px-5 text-xs font-semibold gap-1.5 cursor-pointer bg-primary-action hover:bg-primary-action-hover text-primary-foreground shadow-xs transition-colors"
            >
              {isSaving && <Spinner className="w-3.5 h-3.5" size={14} />}
              <span>{isSaving ? 'جاري الحفظ...' : 'تطبيق القص'}</span>
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
