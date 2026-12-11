import React, { lazy, Suspense, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';

import {
  FluentSection,
  FluentSegmentedControl,
  FluentSettingRow,
  FluentSliderField,
  FluentTooltip,
} from '@/components/ui/blocks';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/huge-icon';
import {
  ArrowClockwise,
  ArrowCounterClockwise,
  Copy,
  Crop,
  Crosshair,
  Eye,
  FlipHorizontal,
  FlipVertical,
  ImageSquare,
  MagicWand,
  PaintBrush,
  Sparkle,
  UserFocus,
  X,
} from '@/components/ui/icons';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { useAiEnhance } from '@/hooks/use-ai-enhance';
import { useBgRemoval } from '@/hooks/use-bg-removal';
import { useFaceFrame } from '@/hooks/use-face-frame';
import { captureSlotCrop, captureSlotRefine } from '@/lib/canvas/image-crop-commit';
import { useEditorStore } from '@/lib/editor-store';
import { SLOT_MAX_ZOOM, SLOT_MIN_ZOOM } from '@/lib/export/export-primitives';
import { isAutoFillGridEnabled, setAutoFillGridEnabled } from '@/lib/local-prefs';
import { IMAGE_FILTERS, filterShortName } from '@/lib/templates';
import { cn } from '@/lib/utils';
import { WORKSPACE_EVENTS } from '@/lib/workspace-events';

import { ColorField, ColorPanel } from './color-panel';
import { hasImageColorChanges } from './element/shared/image-adjust-presets';
import { ImageFilterGrid } from './element/shared/image-filter-grid';
import {
  ButtonProgressBar,
  ImageFilterSliders,
  StudioColorPresets,
} from './element/shared/image-filter-sliders';
import { SlotSizeFields } from './slot-size-fields';

import type { CanvasSlot } from '@/lib/editor-store';
import type { CollageSlotSizeError } from '@/lib/store/slices/collage-slice';

/** صياغة «تطبيق على الكل»: الفشل يشمل كل الخلايا لا الخلية المصدر وحدها. */
const APPLY_ALL_ERROR_MESSAGES: Record<CollageSlotSizeError, string> = {
  'not-found': 'الخلية المصدر غير موجودة',
  invalid: 'المقاس غير صحيح',
  'out-of-bounds': 'هذا المقاس يخرج بعض الخلايا عن حدود الورقة',
  overlap: 'المقاس يتداخل مع خلايا أخرى — استخدم الكولاج الحر للمواضع المخصصة',
};

const CropDialog = lazy(() =>
  import('../dialogs/crop-dialog').then((module) => ({ default: module.CropDialog })),
);
const RefineBgDialog = lazy(() =>
  import('../dialogs/refine-bg-dialog').then((module) => ({ default: module.RefineBgDialog })),
);

/** تبويبات لوح خصائص الخلية القياسية الثلاث الموحدة (Zero Dead Tabs) */
const SLOT_PROPERTIES_TABS = [
  {
    id: 'style',
    label: 'تنسيق',
    ariaLabel: 'التنسيق والقياسات والتحويلات',
    tooltip: 'القياسات والذكاء الاصطناعي والتحويلات وتوزيع الخلية',
  },
  {
    id: 'adjust',
    label: 'ضبط',
    ariaLabel: 'الألوان والضبط',
    tooltip: 'السطوع والتباين ولون الخلفية',
  },
  {
    id: 'effects',
    label: 'تأثير',
    ariaLabel: 'التأثيرات والمرشحات',
    tooltip: 'المرشحات وتأثيرات الصورة',
  },
];

export const SlotProperties = React.memo(function SlotProperties({
  slot,
  onUpdate,
}: {
  slot: CanvasSlot;
  onUpdate: (id: string, patch: Partial<CanvasSlot>) => void;
}) {
  const {
    slots,
    fillAllSlots,
    setSlotImage,
    lastEditedImage,
    applyCollageSlotSizeToAll,
    rotateSlot,
    flipSlotX,
    flipSlotY,
  } = useEditorStore(
    useShallow((state) => ({
      slots: state.slots,
      fillAllSlots: state.fillAllSlots,
      setSlotImage: state.setSlotImage,
      lastEditedImage: state.lastEditedImage,
      applyCollageSlotSizeToAll: state.applyCollageSlotSizeToAll,
      rotateSlot: state.rotateSlot,
      flipSlotX: state.flipSlotX,
      flipSlotY: state.flipSlotY,
    })),
  );
  const [cropTarget, setCropTarget] = useState<ReturnType<typeof captureSlotCrop>>(null);
  useLayoutEffect(() => () => cropTarget?.cancel(), [cropTarget]);
  const [refineTarget, setRefineTarget] = useState<ReturnType<typeof captureSlotRefine>>(null);
  useLayoutEffect(() => () => refineTarget?.cancel(), [refineTarget]);
  const compareCleanupRef = useRef<(() => void) | null>(null);
  useLayoutEffect(
    () => () => {
      compareCleanupRef.current?.();
      compareCleanupRef.current = null;
    },
    [],
  );
  const [lockSlotAspect, setLockSlotAspect] = useState(false);
  const [autoFill, setAutoFill] = useState(isAutoFillGridEnabled);
  const [isComparingOriginal, setIsComparingOriginal] = useState(false);

  const hasColorChanges = hasImageColorChanges(slot);

  const activeFilterObj = useMemo(
    () =>
      slot.filter && slot.filter !== 'none'
        ? IMAGE_FILTERS.find((f) => f.id === slot.filter)
        : undefined,
    [slot.filter],
  );

  const [activeTab, setActiveTab] = useState<string>('style');

  const onUpdateAdapter = React.useCallback(
    (id: string, patch: Partial<CanvasSlot>) => {
      onUpdate(id, patch);
    },
    [onUpdate],
  );

  const { isRemovingBg, bgProgress, bgProgressText, handleCancelBgRemoval, handleRemoveBg } =
    useBgRemoval(onUpdateAdapter);
  const {
    isEnhancing,
    enhanceProgress,
    enhanceProgressText,
    remainingQuota,
    dailyLimit,
    handleEnhance,
  } = useAiEnhance(onUpdateAdapter);
  const { isFraming, frameProgress, frameProgressText, handleCancelFrame, handleFrameFace } =
    useFaceFrame(onUpdateAdapter);

  const handleUseLastImage = () => {
    if (lastEditedImage) {
      setSlotImage(slot.id, lastEditedImage);
      if (autoFill) {
        fillAllSlots(lastEditedImage, slot.id);
      }
    }
  };

  return (
    <div className="min-w-0 font-cairo select-none pb-2" dir="rtl">
      {/* شريط التبويبات القياسي المؤطر على سطح اللوحة الموحد */}
      <Tabs dir="rtl" value={activeTab} onValueChange={setActiveTab} className="w-full gap-3">
        <FluentSegmentedControl<string>
          layoutId="slot-properties-tabs"
          variant="panel"
          ariaLabel="خصائص الخلية"
          value={activeTab}
          onChange={setActiveTab}
          size="md"
          idPrefix="slot-properties-tabs"
          options={SLOT_PROPERTIES_TABS}
        />

        {/* 1. تبويب التنسيق (Style) — بطاقة الصورة والذكاء الاصطناعي في الصدارة كأولوية تفاعلية، يليها مقاس الخلية */}
        <TabsContent
          value="style"
          id="slot-properties-tabs-content-style"
          aria-labelledby="slot-properties-tabs-trigger-style"
          className="mt-0 space-y-2.5 focus-visible:outline-none"
        >
          {/* الصورة والتحسينات */}
          {slot.imageSrc ? (
            <FluentSection title="الصورة" collapsible defaultOpen className="border-border/40 py-2">
              <div className="space-y-2.5">
                {/* أدوات الذكاء الاصطناعي (3 أعمدة متماثلة) */}
                <div className="grid grid-cols-3 gap-1.5">
                  {/* 1. عزل الخلفية */}
                  <FluentTooltip
                    content={
                      isRemovingBg
                        ? bgProgressText || 'إلغاء عزل الخلفية'
                        : 'عزل الخلفية الذكي (AI)'
                    }
                    side="top"
                  >
                    <Button
                      variant={isRemovingBg ? 'destructive' : 'outline'}
                      title={isRemovingBg ? 'إلغاء العزل' : 'عزل الخلفية'}
                      className={cn(
                        'relative overflow-hidden h-13 flex flex-col items-center justify-center gap-1 rounded-md border transition-all cursor-pointer p-1 shadow-2xs',
                        isRemovingBg
                          ? 'bg-destructive-action text-destructive-foreground hover:bg-destructive-action-hover border-transparent'
                          : 'border-border/70 hover:border-primary/50 bg-muted/20 hover:bg-primary/5 text-foreground',
                      )}
                      onClick={isRemovingBg ? handleCancelBgRemoval : () => handleRemoveBg(slot)}
                    >
                      {isRemovingBg ? (
                        <Spinner className="w-4 h-4 shrink-0" size={16} />
                      ) : (
                        <Sparkle className="w-4 h-4 text-primary shrink-0" weight="duotone" />
                      )}
                      <span className="text-mini font-semibold truncate max-w-full leading-tight">
                        {isRemovingBg
                          ? bgProgress > 0
                            ? `إلغاء (${Math.round(bgProgress)}%)`
                            : 'إلغاء'
                          : 'عزل الخلفية'}
                      </span>
                      {isRemovingBg && <ButtonProgressBar progress={bgProgress} />}
                    </Button>
                  </FluentTooltip>

                  {/* 2. ترميم الوجه */}
                  <FluentTooltip
                    content={
                      isEnhancing
                        ? enhanceProgressText || 'جاري ترميم الوجه'
                        : `ترميم وتوضيح الوجه (${remainingQuota}/${dailyLimit} اليوم)`
                    }
                    side="top"
                  >
                    <Button
                      variant="outline"
                      title={`ترميم الوجه (${remainingQuota}/${dailyLimit})`}
                      disabled={isEnhancing || isRemovingBg}
                      className={cn(
                        'relative overflow-hidden h-13 flex flex-col items-center justify-center gap-1 rounded-md border transition-all cursor-pointer p-1 shadow-2xs',
                        isEnhancing && 'border-primary/50 bg-primary/10 text-primary opacity-100',
                        !isEnhancing && isRemovingBg && 'opacity-50 cursor-not-allowed',
                        !isEnhancing &&
                          !isRemovingBg &&
                          'border-border/70 hover:border-primary/50 bg-muted/20 hover:bg-primary/5 text-foreground',
                      )}
                      onClick={() => handleEnhance(slot)}
                    >
                      {!isEnhancing && (
                        <span
                          className="text-mini font-mono text-muted-foreground leading-none select-none"
                          dir="ltr"
                        >
                          {remainingQuota}/{dailyLimit}
                        </span>
                      )}
                      {isEnhancing ? (
                        <Spinner className="w-4 h-4 text-primary shrink-0" size={16} />
                      ) : (
                        <MagicWand className="w-4 h-4 text-primary shrink-0" weight="duotone" />
                      )}
                      <span className="text-mini font-semibold tabular-nums truncate max-w-full leading-tight">
                        {isEnhancing
                          ? enhanceProgress > 0
                            ? `${Math.round(enhanceProgress)}%`
                            : 'جاري...'
                          : 'ترميم الوجه'}
                      </span>
                      {isEnhancing && (
                        <ButtonProgressBar progress={enhanceProgress} tone="primary" />
                      )}
                    </Button>
                  </FluentTooltip>

                  {/* 3. تأطير الوجه */}
                  <FluentTooltip
                    content={
                      isFraming
                        ? frameProgressText || 'إلغاء ضبط الوجه'
                        : 'تأطير وتوسيط الوجه وفق معايير الهوية'
                    }
                    side="top"
                  >
                    <Button
                      variant={isFraming ? 'destructive' : 'outline'}
                      title={isFraming ? 'إلغاء ضبط الوجه' : 'تأطير الوجه تلقائياً'}
                      className={cn(
                        'relative overflow-hidden h-13 flex flex-col items-center justify-center gap-1 rounded-md border transition-all cursor-pointer p-1 shadow-2xs',
                        isFraming
                          ? 'bg-destructive-action text-destructive-foreground hover:bg-destructive-action-hover border-transparent'
                          : 'border-border/70 hover:border-primary/50 bg-muted/20 hover:bg-primary/5 text-foreground',
                      )}
                      onClick={isFraming ? handleCancelFrame : () => handleFrameFace(slot)}
                    >
                      {isFraming ? (
                        <X className="w-4 h-4 text-destructive-foreground shrink-0" weight="bold" />
                      ) : (
                        <UserFocus className="w-4 h-4 text-primary shrink-0" weight="duotone" />
                      )}
                      <span className="text-mini font-semibold truncate max-w-full leading-tight">
                        {isFraming
                          ? frameProgress > 0
                            ? `إلغاء (${Math.round(frameProgress)}%)`
                            : 'إلغاء'
                          : 'تأطير الوجه'}
                      </span>
                      {isFraming && <ButtonProgressBar progress={frameProgress} />}
                    </Button>
                  </FluentTooltip>
                </div>

                {/* شريط التحويلات المدمج (أسلوب Figma / Lightroom): 5 أزرار متكافئة في صف واحد */}
                <div className="grid grid-cols-5 gap-1.5" role="group" aria-label="تحويلات الصورة">
                  <FluentTooltip content="قص وتعديل إطار الصورة" side="top">
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-full border-border/60 shadow-none cursor-pointer hover:bg-primary/5 hover:border-primary/40"
                      onClick={() => setCropTarget(captureSlotCrop(slot.id))}
                      aria-label="قص الصورة"
                    >
                      <Crop className="size-4 text-primary shrink-0" weight="bold" />
                    </Button>
                  </FluentTooltip>

                  <FluentTooltip content="تدوير 90 درجة" side="top">
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-full border-border/60 shadow-none cursor-pointer hover:bg-primary/5 hover:border-primary/40"
                      onClick={() => rotateSlot(slot.id, 90)}
                      aria-label="تدوير 90 درجة"
                    >
                      <ArrowClockwise className="size-4 shrink-0" weight="bold" />
                    </Button>
                  </FluentTooltip>

                  <FluentTooltip content="قلب أفقي" side="top">
                    <Button
                      variant="outline"
                      size="icon"
                      aria-pressed={Boolean(slot.flipX)}
                      className={cn(
                        'h-8 w-full border-border/60 shadow-none cursor-pointer hover:bg-primary/5 hover:border-primary/40',
                        slot.flipX &&
                          'border-primary/45 text-primary bg-primary/10 hover:text-primary',
                      )}
                      onClick={() => flipSlotX(slot.id)}
                      aria-label="قلب أفقي"
                    >
                      <FlipHorizontal
                        className="size-4 shrink-0"
                        weight={slot.flipX ? 'fill' : 'regular'}
                      />
                    </Button>
                  </FluentTooltip>

                  <FluentTooltip content="قلب عمودي" side="top">
                    <Button
                      variant="outline"
                      size="icon"
                      aria-pressed={Boolean(slot.flipY)}
                      className={cn(
                        'h-8 w-full border-border/60 shadow-none cursor-pointer hover:bg-primary/5 hover:border-primary/40',
                        slot.flipY &&
                          'border-primary/45 text-primary bg-primary/10 hover:text-primary',
                      )}
                      onClick={() => flipSlotY(slot.id)}
                      aria-label="قلب عمودي"
                    >
                      <FlipVertical
                        className="size-4 shrink-0"
                        weight={slot.flipY ? 'fill' : 'regular'}
                      />
                    </Button>
                  </FluentTooltip>

                  <FluentTooltip content="إعادة توسيط الصورة وإلغاء الإزاحة" side="top">
                    <Button
                      variant="outline"
                      size="icon"
                      className="h-8 w-full border-border/60 shadow-none cursor-pointer hover:bg-primary/5 hover:border-primary/40"
                      onClick={() => {
                        onUpdate(slot.id, { dragX: 0, dragY: 0, zoom: 1, cropMode: 'centered' });
                        useEditorStore.getState().pushHistory();
                      }}
                      aria-label="توسيط الصورة"
                    >
                      <Crosshair className="size-4 shrink-0" weight="bold" />
                    </Button>
                  </FluentTooltip>
                </div>

                {/* تكبير الصورة داخل الخلية */}
                <div className="pt-0.5">
                  <FluentSliderField
                    label="التكبير"
                    value={Math.round((slot.zoom ?? 1) * 100)}
                    min={SLOT_MIN_ZOOM * 100}
                    max={SLOT_MAX_ZOOM * 100}
                    step={5}
                    unit="%"
                    defaultValue={100}
                    onChange={(v) => onUpdate(slot.id, { zoom: v / 100 })}
                    onCommit={() => useEditorStore.getState().pushHistory()}
                  />
                </div>

                {Boolean(
                  slot.originalImageSrc &&
                  (slot.originalImageSrc !== slot.imageSrc || isComparingOriginal),
                ) && (
                  <div className="space-y-1.5 pt-2 border-t border-border/40">
                    <div className="grid grid-cols-2 gap-1.5">
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 rounded-md border-border/80 hover:bg-destructive/10 hover:text-destructive hover:border-destructive/30 transition-colors text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer shadow-2xs"
                        onClick={() => {
                          onUpdate(slot.id, {
                            imageSrc: slot.originalImageSrc,
                            originalImageSrc: undefined,
                            bgColor: 'transparent',
                          });
                          useEditorStore.getState().pushHistory();
                          toast.success('تمت استعادة الصورة الأصلية');
                        }}
                        title="استعادة الصورة الأصلية"
                      >
                        <ArrowCounterClockwise className="w-3.5 h-3.5 shrink-0" weight="regular" />
                        <span>استعادة الأصل</span>
                      </Button>

                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 rounded-md border-border/80 hover:bg-primary/10 hover:text-primary hover:border-primary/40 transition-colors text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer select-none active:bg-primary-action active:text-primary-foreground shadow-2xs"
                        onPointerDown={() => {
                          compareCleanupRef.current?.();
                          const curr = slot.imageSrc;
                          setIsComparingOriginal(true);
                          onUpdate(slot.id, { imageSrc: slot.originalImageSrc });
                          const restore = () => {
                            setIsComparingOriginal(false);
                            onUpdate(slot.id, { imageSrc: curr });
                            cleanup();
                          };
                          const cleanup = () => {
                            window.removeEventListener('pointerup', restore);
                            window.removeEventListener('pointercancel', restore);
                            window.removeEventListener('blur', restore);
                            if (compareCleanupRef.current === cleanup) {
                              compareCleanupRef.current = null;
                            }
                          };
                          compareCleanupRef.current = cleanup;
                          window.addEventListener('pointerup', restore);
                          window.addEventListener('pointercancel', restore);
                          window.addEventListener('blur', restore);
                        }}
                        title="اضغط مطولاً للمقارنة"
                      >
                        <Eye className="w-3.5 h-3.5 shrink-0" weight="regular" />
                        <span>مقارنة الأصل</span>
                      </Button>
                    </div>

                    <Button
                      type="button"
                      variant="outline"
                      className="w-full h-8 text-xs font-semibold transition-colors duration-200 flex items-center justify-center px-3 gap-1.5 cursor-pointer rounded-md border-border/70 hover:border-primary/50 bg-muted/20 hover:bg-muted/50 text-muted-foreground hover:text-foreground shadow-2xs"
                      onClick={() => setRefineTarget(captureSlotRefine(slot.id))}
                      title="تعديل العزل يدوياً"
                    >
                      <PaintBrush className="w-3.5 h-3.5 text-primary shrink-0" weight="regular" />
                      <span>تعديل العزل يدوياً</span>
                    </Button>
                  </div>
                )}
              </div>
            </FluentSection>
          ) : (
            <FluentSection title="الصورة" collapsible defaultOpen className="border-border/40 py-2">
              <div className="space-y-2">
                <Button
                  type="button"
                  variant="outline"
                  className="h-8 w-full gap-1.5 text-xs font-semibold shadow-none cursor-pointer"
                  onClick={() =>
                    window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.openFileDialog))
                  }
                >
                  <ImageSquare className="size-3.5 text-muted-foreground shrink-0" />
                  <span>إدراج صورة</span>
                </Button>
                {lastEditedImage ? (
                  <Button
                    variant="secondary"
                    className="h-8 w-full gap-1.5 text-xs font-semibold shadow-none cursor-pointer"
                    onClick={handleUseLastImage}
                    aria-label="آخر صورة"
                  >
                    <Copy className="size-3.5 text-muted-foreground shrink-0" />
                    <span>استخدام آخر صورة</span>
                  </Button>
                ) : (
                  <p className="py-1 text-center text-xs text-muted-foreground select-none">
                    أو انقر نقراً مزدوجاً على الخلية
                  </p>
                )}
              </div>
            </FluentSection>
          )}

          {/* مقاس الخلية — أبعاد الحاوية الهندسية وسلوك التعبئة */}
          <FluentSection
            title="مقاس الخلية"
            collapsible
            defaultOpen
            className="border-border/40 py-2"
            action={
              slots.length > 1 ? (
                <button
                  type="button"
                  onClick={() => {
                    const result = applyCollageSlotSizeToAll(slot.id);
                    if (result.ok) {
                      toast.success('تم توحيد مقاس الخلايا');
                    } else {
                      toast.error(APPLY_ALL_ERROR_MESSAGES[result.reason]);
                    }
                  }}
                  className="text-mini font-medium text-primary hover:text-primary/80 transition-colors cursor-pointer px-1 py-0.5 rounded-sm focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
                >
                  تطبيق على الكل
                </button>
              ) : undefined
            }
          >
            <div className="space-y-2.5">
              <SlotSizeFields
                key={slot.id}
                slot={slot}
                lockAspect={lockSlotAspect}
                onLockAspectChange={() => setLockSlotAspect((value) => !value)}
              />

              <FluentSettingRow
                label="تعبئة تلقائية"
                tooltip="عند التفعيل، يطبّق لون الخلفية واستخدام آخر صورة على جميع خانات الورقة"
                className="py-0.5 pt-1 border-t border-border/30"
              >
                <Switch
                  checked={autoFill}
                  onCheckedChange={(checked) => {
                    setAutoFill(checked);
                    setAutoFillGridEnabled(checked);
                  }}
                  aria-label="تعبئة تلقائية"
                />
              </FluentSettingRow>
            </div>
          </FluentSection>
        </TabsContent>

        {/* 2. تبويب الضبط (Adjust) — الخلفية، السطوع، التباين، والتشبع */}
        <TabsContent
          value="adjust"
          id="slot-properties-tabs-content-adjust"
          aria-labelledby="slot-properties-tabs-trigger-adjust"
          className="mt-0 space-y-2.5 focus-visible:outline-none"
        >
          {slot.imageSrc ? (
            <FluentSection
              title="ألوان الصورة"
              collapsible
              defaultOpen
              className="border-border/40 py-2.5"
              action={
                hasColorChanges ? (
                  <button
                    type="button"
                    aria-label="إعادة تعيين الألوان"
                    onClick={() => {
                      onUpdate(slot.id, {
                        filter: 'none',
                        brightness: 100,
                        contrast: 100,
                        saturation: 100,
                      });
                      useEditorStore.getState().pushHistory();
                    }}
                    className="inline-flex items-center gap-1 text-mini text-muted-foreground hover:text-foreground transition-colors cursor-pointer px-1 py-0.5 rounded-sm focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
                  >
                    <ArrowCounterClockwise className="size-3 shrink-0" />
                    <span>إعادة تعيين</span>
                  </button>
                ) : undefined
              }
            >
              <FluentSettingRow
                label={autoFill ? 'الخلفية (كل الخانات)' : 'الخلفية'}
                className="py-0"
              >
                <ColorPanel wheelPosition="bottom">
                  <ColorField
                    color={slot.bgColor ?? 'transparent'}
                    onChange={(val: string) => {
                      const freshStore = useEditorStore.getState();
                      if (autoFill) {
                        freshStore.updateSlotsBatch(
                          freshStore.slots.map((s) => s.id),
                          { bgColor: val },
                        );
                      } else {
                        onUpdate(slot.id, { bgColor: val });
                      }
                    }}
                    onCommit={() => useEditorStore.getState().pushHistory()}
                    className="w-full border-border/60 shadow-none"
                    ariaLabel="لون الخلفية"
                  />
                </ColorPanel>
              </FluentSettingRow>

              <div className="space-y-2.5 pt-1">
                <StudioColorPresets values={slot} onApply={(patch) => onUpdate(slot.id, patch)} />
                <ImageFilterSliders
                  targetId={slot.id}
                  values={slot}
                  onPatch={(patch) => onUpdate(slot.id, patch)}
                />
              </div>
            </FluentSection>
          ) : (
            <div className="py-8 text-center text-xs text-muted-foreground select-none">
              اختر صورة للخلية لضبط ألوانها
            </div>
          )}
        </TabsContent>

        {/* 3. تبويب التأثيرات (Effects) — المرشحات */}
        <TabsContent
          value="effects"
          id="slot-properties-tabs-content-effects"
          aria-labelledby="slot-properties-tabs-trigger-effects"
          className="mt-0 space-y-2.5 focus-visible:outline-none"
        >
          {slot.imageSrc ? (
            <FluentSection
              title="المرشحات"
              collapsible
              defaultOpen
              className="border-border/40 py-2.5"
              badge={
                activeFilterObj ? (
                  <span className="text-mini font-normal text-primary">
                    · {filterShortName(activeFilterObj.name)}
                  </span>
                ) : undefined
              }
              action={
                activeFilterObj ? (
                  <button
                    type="button"
                    onClick={() => {
                      onUpdate(slot.id, { filter: 'none' });
                      useEditorStore.getState().pushHistory();
                    }}
                    className="text-mini text-muted-foreground hover:text-foreground transition-colors cursor-pointer px-1 rounded-sm focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
                  >
                    إزالة
                  </button>
                ) : undefined
              }
            >
              <ImageFilterGrid
                imageSrc={slot.imageSrc}
                activeFilter={slot.filter}
                onSelect={(filter) => {
                  onUpdate(slot.id, { filter });
                  useEditorStore.getState().pushHistory();
                }}
              />
            </FluentSection>
          ) : (
            <div className="py-8 text-center text-xs text-muted-foreground select-none">
              اختر صورة للخلية لتطبيق المرشحات
            </div>
          )}
        </TabsContent>
      </Tabs>

      {/* حوار القص */}
      {cropTarget && (
        <Suspense fallback={null}>
          <CropDialog
            open
            onOpenChange={(open) => {
              if (!open) {
                cropTarget.cancel();
                setCropTarget(null);
              }
            }}
            imageSrc={cropTarget.imageSrc}
            originalImageSrc={cropTarget.originalImageSrc}
            targetAspect={cropTarget.targetAspect}
            targetAspectLabel={cropTarget.targetAspectLabel}
            targetPhysicalMm={cropTarget.targetPhysicalMm}
            onCropSave={cropTarget.onSave}
          />
        </Suspense>
      )}

      {/* حوار تعديل العزل يدوياً للخلية */}
      {refineTarget && (
        <Suspense fallback={null}>
          <RefineBgDialog
            open
            onOpenChange={(open) => {
              if (!open) {
                refineTarget.cancel();
                setRefineTarget(null);
              }
            }}
            element={refineTarget.element}
            onSave={refineTarget.onSave}
          />
        </Suspense>
      )}
    </div>
  );
});
