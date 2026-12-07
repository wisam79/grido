import React, { useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';

import { getPhotoDimensions } from '@/components/editor/panels/collage/collage-grid-math';
import { FluentSettingRow, FluentTooltip } from '@/components/ui/blocks';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { CaretDown, Check, LockSimple, LockSimpleOpen } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import {
  getCollageGeometry,
  getSlotRect,
  isBakedCollageLayout,
} from '@/lib/canvas/collage-geometry';
import { mmToPx, pxToMm } from '@/lib/canvas/units';
import { useEditorStore } from '@/lib/editor-store';
import { getEffectiveDpi } from '@/lib/templates';
import { cn } from '@/lib/utils';

import type { PhotoGridType } from '@/components/editor/panels/collage/collage-grid-math';
import type { CanvasSlot } from '@/lib/editor-store';
import type { CollageSlotSizeError } from '@/lib/store/slices/collage-slice';

const SIZE_INPUT_CLASS =
  'h-8 min-w-0 ps-2 pe-7 text-start font-mono text-sm tabular-nums border-border/60 shadow-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none';

/** مقاسات الصور الجاهزة للاختيار السريع — نفس المقاسات في لوحة الشبكة */
const PRESET_PHOTO_TYPES: PhotoGridType[] = [
  'iq-national-id',
  'iq-civil-id',
  'us-visa',
  'iq-general-id',
  'iq-transactions',
];

/** تسامح مطابقة أبعاد الخلية الحالية مع المقاسات القياسية بالمليمتر */
const PRESET_MATCH_TOLERANCE_MM = 0.25;

function findMatchingPreset(widthMM: number, heightMM: number) {
  for (const type of PRESET_PHOTO_TYPES) {
    const dims = getPhotoDimensions(type);
    if (
      Math.abs(widthMM - dims.wMM) <= PRESET_MATCH_TOLERANCE_MM &&
      Math.abs(heightMM - dims.hMM) <= PRESET_MATCH_TOLERANCE_MM
    ) {
      return { type, ...dims };
    }
  }
  return null;
}

/** رسائل فشل تعديل مقاس الخلية — مصدر واحد بدل نسخة في كل مستهلك. */
const SIZE_ERROR_MESSAGES: Record<CollageSlotSizeError, string> = {
  'not-found': 'الخلية غير موجودة',
  invalid: 'المقاس غير صحيح',
  'out-of-bounds': 'المقاس يتجاوز حدود الورقة من موضع الخلية الحالي',
  overlap: 'المقاس يتداخل مع خلية أخرى — استخدم الكولاج الحر للمواضع المخصصة',
};

/** حقول سياقية لمقاس الخلية المحددة؛ تُحفظ كخطوة تراجع واحدة عند تأكيد القيمة. */
export function SlotSizeFields({
  slot,
  lockAspect,
  onLockAspectChange,
}: {
  slot: CanvasSlot;
  lockAspect: boolean;
  onLockAspectChange: () => void;
}) {
  const {
    canvasWidth,
    canvasHeight,
    collageGap,
    collageMargin,
    hasPhysicalLayout,
    storedDpi,
    resizeCollageSlot,
  } = useEditorStore(
    useShallow((state) => ({
      canvasWidth: state.canvasWidth,
      canvasHeight: state.canvasHeight,
      collageGap: state.collageGap,
      collageMargin: state.collageMargin,
      hasPhysicalLayout: isBakedCollageLayout(state.collageTemplate),
      storedDpi: state.printSettings.dpi || 300,
      resizeCollageSlot: state.resizeCollageSlot,
    })),
  );
  const dpi = useMemo(
    () => getEffectiveDpi(canvasWidth, canvasHeight, storedDpi),
    [canvasWidth, canvasHeight, storedDpi],
  );
  const geo = useMemo(
    () =>
      getCollageGeometry(canvasWidth, canvasHeight, collageMargin, collageGap, hasPhysicalLayout),
    [canvasWidth, canvasHeight, collageMargin, collageGap, hasPhysicalLayout],
  );
  const rect = useMemo(() => getSlotRect(slot, geo), [slot, geo]);
  const widthMM = pxToMm(rect.width, dpi);
  const heightMM = pxToMm(rect.height, dpi);
  const safeWidthMM = Number.isFinite(widthMM) ? widthMM : null;
  const safeHeightMM = Number.isFinite(heightMM) ? heightMM : null;
  const [width, setWidth] = useState(() => (safeWidthMM !== null ? safeWidthMM.toFixed(1) : ''));
  const [height, setHeight] = useState(() =>
    safeHeightMM !== null ? safeHeightMM.toFixed(1) : '',
  );
  const [activeField, setActiveField] = useState<'width' | 'height' | null>(null);
  const [prevWidthMM, setPrevWidthMM] = useState<number | null>(safeWidthMM);
  const [prevHeightMM, setPrevHeightMM] = useState<number | null>(safeHeightMM);
  const skipCommitRef = useRef(false);

  // مزامنة المسودات مع تحديثات الكانفاس/الهندسة (الورق، DPI، الفجوة، الهامش)
  // دون إعادة تركيب المكون وفقدان تركيز لوحة المفاتيح
  if (safeWidthMM !== null && !Object.is(safeWidthMM, prevWidthMM)) {
    setPrevWidthMM(safeWidthMM);
    if (activeField !== 'width') {
      setWidth(safeWidthMM.toFixed(1));
    }
  }
  if (safeHeightMM !== null && !Object.is(safeHeightMM, prevHeightMM)) {
    setPrevHeightMM(safeHeightMM);
    if (activeField !== 'height') {
      setHeight(safeHeightMM.toFixed(1));
    }
  }

  const matchedPreset = findMatchingPreset(safeWidthMM ?? 0, safeHeightMM ?? 0);

  const resetDraft = () => {
    if (safeWidthMM !== null) setWidth(safeWidthMM.toFixed(1));
    if (safeHeightMM !== null) setHeight(safeHeightMM.toFixed(1));
  };

  const commitSize = (axis: 'width' | 'height') => {
    let nextW = Number(width);
    let nextH = Number(height);
    if (!Number.isFinite(nextW) || !Number.isFinite(nextH) || nextW <= 0 || nextH <= 0) {
      toast.error('أدخل مقاسًا صحيحًا أكبر من صفر');
      resetDraft();
      return;
    }
    if (lockAspect) {
      const ratio = rect.width / rect.height;
      if (axis === 'width') nextH = nextW / ratio;
      else nextW = nextH * ratio;
    }
    // أقصى عرض/ارتفاع مطبّع هو 1 (= المساحة المتاحة كاملة)؛ الفجوة تُطرح من
    // عرض الخانة الناتج وليست من سقف المساحة، وإلا مُنع المستخدم من ملء الورقة.
    const maxW = pxToMm(geo.availW, dpi);
    const maxH = pxToMm(geo.availH, dpi);
    if (maxW < 1 || maxH < 1) {
      toast.error('لا توجد مساحة كافية لهذه الخلية على الورقة');
      resetDraft();
      return;
    }
    if (lockAspect) {
      // تصغير متناسب بدل قصّ كل بُعد منفرداً حتى لا تنكسر نسبة القفل.
      const scale = Math.min(1, maxW / nextW, maxH / nextH);
      nextW *= scale;
      nextH *= scale;
    } else {
      // بلا قفل: يُقيَّد كل بُعد بمساحته المستقلة — لا يُصغَّر البُعد الآخر خفيةً.
      nextW = Math.min(nextW, maxW);
      nextH = Math.min(nextH, maxH);
    }
    if (nextW < 1 || nextH < 1) {
      toast.error('الحد الأدنى لمقاس الخلية هو 1 مم');
      resetDraft();
      return;
    }
    // عكس معادلة getSlotRect: w = (px + gap) / (avail + gap).
    const nextNormalizedW = (mmToPx(nextW, dpi) + geo.gap) / (geo.availW + geo.gap);
    const nextNormalizedH = (mmToPx(nextH, dpi) + geo.gap) / (geo.availH + geo.gap);
    const result = resizeCollageSlot(slot.id, nextNormalizedW, nextNormalizedH);
    if (!result.ok) {
      toast.error(SIZE_ERROR_MESSAGES[result.reason]);
      resetDraft();
      return;
    }
    setWidth(nextW.toFixed(1));
    setHeight(nextH.toFixed(1));
  };

  const fieldProps = (axis: 'width' | 'height') => ({
    type: 'number' as const,
    min: 1,
    step: 0.1,
    dir: 'ltr' as const,
    title: 'أدخل المقاس ثم اضغط Enter للتطبيق، أو Esc للإلغاء',
    onFocus: (event: React.FocusEvent<HTMLInputElement>) => {
      setActiveField(axis);
      event.currentTarget.select();
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'Enter') event.currentTarget.blur();
      if (event.key === 'Escape') {
        skipCommitRef.current = true;
        resetDraft();
        event.currentTarget.blur();
      }
    },
    onBlur: () => {
      setActiveField(null);
      if (skipCommitRef.current) {
        skipCommitRef.current = false;
        return;
      }
      const baseline =
        axis === 'width'
          ? safeWidthMM !== null
            ? safeWidthMM.toFixed(1)
            : ''
          : safeHeightMM !== null
            ? safeHeightMM.toFixed(1)
            : '';
      const currentVal = axis === 'width' ? width : height;
      if (currentVal === baseline) return;
      commitSize(axis);
    },
  });

  /** تطبيق مقاس جاهز على الخلية — يحوّل المليمتر إلى إحداثيات طبيعية ويطبّقها. */
  const applyPresetSize = (photoType: PhotoGridType) => {
    const { wMM, hMM } = getPhotoDimensions(photoType);
    const normalizedW = (mmToPx(wMM, dpi) + geo.gap) / (geo.availW + geo.gap);
    const normalizedH = (mmToPx(hMM, dpi) + geo.gap) / (geo.availH + geo.gap);
    const result = resizeCollageSlot(slot.id, normalizedW, normalizedH);
    if (!result.ok) {
      toast.error(SIZE_ERROR_MESSAGES[result.reason]);
      return;
    }
    setWidth(wMM.toFixed(1));
    setHeight(hMM.toFixed(1));
    toast.success(`تم تطبيق مقاس ${getPhotoDimensions(photoType).label}`);
  };

  return (
    <div className="space-y-2" dir="rtl">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="h-8 w-full justify-between gap-2 px-2.5 text-xs font-sans border-border/60 shadow-none"
            title={hasPhysicalLayout ? 'تغيير المقاس يحوّل القالب إلى تخطيط مخصص' : undefined}
          >
            <span
              className={cn(
                'truncate',
                matchedPreset ? 'font-medium text-foreground' : 'text-muted-foreground',
              )}
            >
              {matchedPreset ? matchedPreset.label : 'اختر مقاسًا...'}
            </span>
            <CaretDown className="size-3.5 shrink-0 text-muted-foreground" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="w-56 font-cairo text-xs">
          {PRESET_PHOTO_TYPES.map((type) => {
            const { wMM, hMM, label } = getPhotoDimensions(type);
            const isSelected = matchedPreset?.type === type;
            return (
              <DropdownMenuItem
                key={type}
                onClick={() => applyPresetSize(type)}
                className={cn(
                  'cursor-pointer flex items-center justify-between gap-2 py-1.5',
                  isSelected && 'bg-primary/10 text-primary font-semibold',
                )}
              >
                <span className="flex items-center gap-1.5 min-w-0">
                  <Check
                    className={cn(
                      'size-3.5 shrink-0',
                      isSelected ? 'text-primary opacity-100' : 'opacity-0',
                    )}
                    weight="bold"
                  />
                  <span className="truncate font-medium">{label}</span>
                </span>
                <span className="text-mini text-muted-foreground font-mono shrink-0" dir="ltr">
                  {wMM}×{hMM} مم
                </span>
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>

      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-end gap-1.5">
        <FluentSettingRow
          label={<label htmlFor={`slot-width-${slot.id}`}>العرض</label>}
          layout="vertical"
          className="min-w-0"
        >
          <div className="relative" dir="ltr">
            <Input
              id={`slot-width-${slot.id}`}
              aria-label="عرض الخلية بالمليمتر"
              value={width}
              onChange={(event) => setWidth(event.target.value)}
              {...fieldProps('width')}
              className={SIZE_INPUT_CLASS}
            />
            <span className="pointer-events-none absolute end-2 top-1/2 -translate-y-1/2 text-xs font-sans text-muted-foreground select-none">
              مم
            </span>
          </div>
        </FluentSettingRow>

        <FluentTooltip content={lockAspect ? 'إلغاء قفل النسبة' : 'قفل نسبة الأبعاد'} side="top">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={lockAspect ? 'إلغاء قفل نسبة الأبعاد' : 'قفل نسبة الأبعاد'}
            aria-pressed={lockAspect}
            className={cn(
              'size-8 shrink-0 text-muted-foreground hover:text-foreground hover:bg-accent/60',
              lockAspect && 'text-primary bg-primary/15 hover:bg-primary/20 hover:text-primary',
            )}
            onClick={onLockAspectChange}
          >
            {lockAspect ? (
              <LockSimple className="size-3.5" weight="fill" />
            ) : (
              <LockSimpleOpen className="size-3.5" weight="regular" />
            )}
          </Button>
        </FluentTooltip>

        <FluentSettingRow
          label={<label htmlFor={`slot-height-${slot.id}`}>الارتفاع</label>}
          layout="vertical"
          className="min-w-0"
        >
          <div className="relative" dir="ltr">
            <Input
              id={`slot-height-${slot.id}`}
              aria-label="ارتفاع الخلية بالمليمتر"
              value={height}
              onChange={(event) => setHeight(event.target.value)}
              {...fieldProps('height')}
              className={SIZE_INPUT_CLASS}
            />
            <span className="pointer-events-none absolute end-2 top-1/2 -translate-y-1/2 text-xs font-sans text-muted-foreground select-none">
              مم
            </span>
          </div>
        </FluentSettingRow>
      </div>
    </div>
  );
}
