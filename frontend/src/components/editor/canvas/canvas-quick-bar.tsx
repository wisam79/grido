import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/ui/button';
import { X } from '@/components/ui/icons';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { useCanvasInteraction } from '@/lib/canvas/canvas-interaction-store';
import {
  getAvailableAdjacentSlotDirections,
  getCollageGeometry,
  getSlotRect,
  isBakedCollageLayout,
} from '@/lib/canvas/collage-geometry';
import { getElementVisualBox } from '@/lib/canvas/element-geometry';
import { CANVAS_VIEW_TRANSFORM_EVENT, clientToLocal } from '@/lib/canvas/viewport-geometry';
import { useEditorStore } from '@/lib/editor-store';
import { openImageFileDialog, persistPickedImage } from '@/lib/io/file-dialog-utils';
import { ensureSlotCompatibleSource } from '@/lib/io/svg-slot-compat';
import { isAutoFillGridEnabled } from '@/lib/local-prefs';
import { createLogger } from '@/lib/logger';
import { getSelectionElements } from '@/lib/selection-properties';

import { useCanvasOverlayHost } from './canvas-overlay-host';
import { QuickBarElementSection } from './quick-bar/quick-bar-element-section';
import { QuickBarMultiSelectionSection } from './quick-bar/quick-bar-multi-selection-section';
import { QuickBarSlotSection } from './quick-bar/quick-bar-slot-section';

import type { CanvasElement, CanvasSlot } from '@/lib/store/types';

const logger = createLogger('canvas-quick-bar');
const EMPTY_ELEMENTS: CanvasElement[] = [];
const EMPTY_SLOTS: CanvasSlot[] = [];

/**
 * CanvasQuickBar — الشريط السريع العائم **فوق العنصر المحدد** داخل ورقة الكانفاس.
 *
 * 🧭 الأقسام الثلاثة (خلية الكولاج / التحديد المتعدد / العنصر الحر) في ملفات
 * مستقلة تحت quick-bar/. كان الشريط مثبتاً بـ`top-3 left-1/2` على قشرة الكانفس
 * فكان **يغطي المساطر العلوية** و**ينفصل بصرياً** عن العنصر المحدد (خاصة مع
 * الأوراق الطويلة A4). الآن يُحسب موضعه من الصندوق المحيط للتحديد:
 *
 * 📐 التموضع: فوق منتصف العنصر بفجوة ثابتة؛ فإن ضاقت المساحة انقلب تحته،
 * وإن لم تصح الحالتان القِ بحافة الورقة العليا. والقص دائماً **داخل حدود
 * الورقة** — لا يلمس المساطر ولا أزرار الـ viewport في زوايا مساحة العمل.
 *
 * 🧷 قاعدة السكون (Rest State Invariant): أثناء سحب أو تحجيم أو تعديل العنصر
 * يختفي الشريط تماماً مانعاً حجب الرؤية أو إعاقة دلائل المحاذاة الذكية،
 * ثم ينزلق بسلاسة ويظهر في الموضع الجديد فور استقرار العنصر في حالة السكون.
 *
 * 🎯 نطاق هذا الشريط: **الموضع على الورقة** (ترتيب الطبقة، تدوير، قلب،
 * توزيع، تعبئة الصف/العمود، تفريغ الخلية، مقارنة بالأصل). أما خصائص العنصر
 * فموطنها الشريط العلوي (ToolbarSelectionTools).
 */

/** صندوق المرساة بإحداثيات بكسلية داخل مساحة الورقة المعروضة */
interface AnchorBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** صندوق عنصر حر (مع الدوران) بإحداثيات بكسلية داخل الورقة */
function pixelBoxOfElement(
  el: Pick<CanvasElement, 'x' | 'y' | 'width' | 'height'> & { rotation?: number },
  canvasWidth: number,
  canvasHeight: number,
  displayW: number,
  displayH: number,
): AnchorBox {
  const vb = getElementVisualBox(el, canvasWidth, canvasHeight);
  return {
    left: vb.x * displayW,
    top: vb.y * displayH,
    width: vb.width * displayW,
    height: vb.height * displayH,
  };
}

const GAP_PX = 5; // فجوة الشريط عن الصندوق المحيط
const EDGE_PX = 4; // هامش أمان من حواف الورقة
/**
 * 🧭 مسافة الخلوص الإضافية لمقبض التدوير (`rotater`) في المحوّل:
 * يمتد مقبض التدوير في `EditorTransformer` بـ `rotateAnchorOffset = 26px`
 * مع نصف قطر مقبض `7px` وحشوة إطار `padding = 3px` (أي ~36px في فضاء العرض).
 */
const ROTATE_ANCHOR_CLEARANCE_PX = 38;

export const CanvasQuickBar = React.memo(function CanvasQuickBar({
  printMode = false,
  isContextMenuOpen = false,
}: {
  printMode?: boolean;
  isContextMenuOpen?: boolean;
}) {
  const {
    mode,
    selectedId,
    selectedIds,
    canvasWidth,
    canvasHeight,
    collageMargin,
    collageGap,
    collageTemplate,
    showRuler,
    setSlotImage,
    fillAllSlots,
    selectElement,
  } = useEditorStore(
    useShallow((state) => ({
      mode: state.mode,
      selectedId: state.selectedId,
      selectedIds: state.selectedIds,
      canvasWidth: state.canvasWidth,
      canvasHeight: state.canvasHeight,
      collageMargin: state.mode === 'collage' ? state.collageMargin : 0,
      collageGap: state.mode === 'collage' ? state.collageGap : 0,
      collageTemplate: state.mode === 'collage' ? state.collageTemplate : null,
      showRuler: state.showRuler,
      setSlotImage: state.setSlotImage,
      fillAllSlots: state.fillAllSlots,
      selectElement: state.selectElement,
    })),
  );
  // اشتراك انتقائي بالعناصر المحددة فقط في الوضع الحر، وبالخانات فقط عند وجود تحديد في الكولاج
  const selectedElements = useEditorStore(
    useShallow((state) =>
      state.mode === 'single' && (state.selectedId || state.selectedIds.length > 0)
        ? getSelectionElements(state.elements, state.selectedIds, state.selectedId)
        : EMPTY_ELEMENTS,
    ),
  );
  const slots = useEditorStore((state) =>
    state.mode === 'collage' && (state.selectedId || state.selectedIds.length > 0)
      ? state.slots
      : EMPTY_SLOTS,
  );

  const [isFileDialogOpen, setIsFileDialogOpen] = useState(false);
  const overlayHost = useCanvasOverlayHost();

  // 📐 موضع الورقة (#canvas-area) داخل حاوية العناصر العائمة — الحاوية تغطي
  // قشرة الكانفس كاملة بما فيها المساطر، فلا بد من إزاحة الورقة داخلها.
  const [canvasBox, setCanvasBox] = useState<AnchorBox | null>(null);
  const committedBoxRef = useRef(canvasBox);
  const barRef = useRef<HTMLDivElement | null>(null);
  const transformRef = useRef<(() => void) | null>(null);
  useLayoutEffect(() => {
    committedBoxRef.current = canvasBox;
    if (barRef.current) {
      barRef.current.style.transform = '';
      barRef.current.style.transformOrigin = '';
    }
    transformRef.current?.();
  }, [canvasBox]);
  // 📏 مقاس الشريط الفعلي بعد الرسم (يتغير بين الأقسام: خلية/عنصر/تحديد متعدد)
  const barObserverRef = useRef<ResizeObserver | null>(null);
  const [barSize, setBarSize] = useState({ w: 190, h: 30 });

  // قياس موضع الورقة — يُعاد عبر ResizeObserver (يلتقط الزوم وتغيّر الحجم
  // وتفريع/طي الألواح الجانبية) فلا حاجة للاشتراك بالزوم يدوياً هنا.
  useEffect(() => {
    const canvasEl = document.getElementById('canvas-area');
    if (!overlayHost || !canvasEl) {
      setCanvasBox(null);
      return;
    }
    // التمرير داخل مساحة العمل يحرّك الورقة دون تغيير مقاسها — لا يلتقطه
    // ResizeObserver، فنستمع له مباشرة على الحاوية القابلة للتمرير.
    const scroller = canvasEl.closest('.workspace-grid');
    const readBox = () => {
      const hostRect = overlayHost.getBoundingClientRect();
      const rect = canvasEl.getBoundingClientRect();
      const local = clientToLocal(
        hostRect,
        { w: overlayHost.clientWidth, h: overlayHost.clientHeight },
        rect.left,
        rect.top,
      );
      return {
        left: local.x,
        top: local.y,
        width: rect.width / local.scaleX,
        height: rect.height / local.scaleY,
      };
    };
    // During wheel/pan move the portal imperatively, with the same uniform
    // transform as the paper. No React state writes on animation frames.
    const transform = () => {
      const base = committedBoxRef.current;
      const bar = barRef.current;
      if (!base || !bar || base.width <= 0) return;
      const next = readBox();
      const ratio = next.width / base.width;
      const left = Number.parseFloat(bar.style.left) || 0;
      const top = Number.parseFloat(bar.style.top) || 0;
      const dx = next.left + (left - base.left) * ratio - left;
      const dy = next.top + (top - base.top) * ratio - top;
      if (Math.abs(dx) < 0.05 && Math.abs(dy) < 0.05 && Math.abs(ratio - 1) < 0.001) {
        bar.style.transform = '';
        return;
      }
      bar.style.transformOrigin = '0 0';
      bar.style.transform = `translate3d(${dx}px, ${dy}px, 0) scale(${ratio})`;
    };
    transformRef.current = transform;
    const measure = () => {
      const next = readBox();
      setCanvasBox((prev) => {
        if (
          prev &&
          Math.abs(prev.left - next.left) < 0.5 &&
          Math.abs(prev.top - next.top) < 0.5 &&
          Math.abs(prev.width - next.width) < 0.5 &&
          Math.abs(prev.height - next.height) < 0.5
        ) {
          return prev;
        }
        return next;
      });
    };
    const onTransform = (event: Event) => {
      if ((event as CustomEvent<{ settled: boolean }>).detail.settled) {
        if (barRef.current) {
          barRef.current.style.transform = '';
        }
        measure();
      } else {
        transform();
      }
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(canvasEl);
    ro.observe(overlayHost);
    window.addEventListener('resize', measure);
    scroller?.addEventListener('scroll', measure, { passive: true });
    scroller?.addEventListener(CANVAS_VIEW_TRANSFORM_EVENT, onTransform);
    return () => {
      ro.disconnect();
      transformRef.current = null;
      window.removeEventListener('resize', measure);
      scroller?.removeEventListener('scroll', measure);
      scroller?.removeEventListener(CANVAS_VIEW_TRANSFORM_EVENT, onTransform);
    };
  }, [overlayHost]);

  // 📏 قياس مقاس الشريط: مراقب على عنصر الشريط نفسه يلتقط تغيّر القسم المعروض
  // (خلية/عنصر/تحديد متعدد) وتغيّر تحميل الخطوط، بلا قراءة أبعاد في كل رسم
  // وبلا قائمة اعتماديات هشّة. مرجع callback يضمن إعادة الربط عند تبديل مسار الرسم.
  const measureBar = useCallback((node: HTMLDivElement) => {
    const w = node.offsetWidth;
    const h = node.offsetHeight;
    setBarSize((prev) => (prev.w === w && prev.h === h ? prev : { w, h }));
  }, []);

  const attachBar = useCallback(
    (node: HTMLDivElement | null) => {
      barRef.current = node;
      barObserverRef.current?.disconnect();
      barObserverRef.current = null;
      if (!node) return;
      measureBar(node);
      const ro = new ResizeObserver(() => measureBar(node));
      ro.observe(node);
      barObserverRef.current = ro;
    },
    [measureBar],
  );

  const isDragging = useCanvasInteraction((s) => s.isDragging);
  const isTransforming = useCanvasInteraction((s) => s.isTransforming);
  const isCroppingImage = useCanvasInteraction((s) => Boolean(s.croppingElementId));
  const isEditingText = useEditorStore((s) => Boolean(s.editingTextId));

  const selectedSlot = mode === 'collage' ? slots?.find((s) => s.id === selectedId) : undefined;
  const selectedElement =
    mode === 'single'
      ? (selectedElements.find((e) => e.id === selectedId) ?? selectedElements[0])
      : undefined;

  const hasSlotSection = Boolean(selectedSlot) && selectedIds.length <= 1;
  const hasElementSection = Boolean(selectedElement) && selectedIds.length <= 1;
  const hasMultiSection = selectedIds.length >= 2;

  // 🧷 قاعدة السكون (Rest State Invariant): يظهر الشريط فقط في حالة السكون
  // التام للعناصر. يختفي تماماً أثناء السحب أو التحجيم أو تدوير المقابض
  // أو تحرير النصوص أو ضبط الكادر، ليتيح رؤية كاملة للمرسم ودلائل المحاذاة،
  // ثم يعود للظهور بسلاسة بعد الاستقرار.
  if (
    printMode ||
    isContextMenuOpen ||
    isDragging ||
    isTransforming ||
    isCroppingImage ||
    isEditingText ||
    (!hasSlotSection && !hasElementSection && !hasMultiSection)
  ) {
    return null;
  }

  const handleOpenFileForSlot = async () => {
    if (!selectedSlot || isFileDialogOpen) return;
    setIsFileDialogOpen(true);
    try {
      const [b64] = await openImageFileDialog(false);
      if (b64) {
        const persisted = await persistPickedImage(b64);
        const srcToUse = await ensureSlotCompatibleSource(persisted);
        setSlotImage(selectedSlot.id, srcToUse);
        if (isAutoFillGridEnabled()) {
          fillAllSlots(srcToUse, selectedSlot.id);
        }
      }
    } catch (err) {
      logger.error(err);
    } finally {
      setIsFileDialogOpen(false);
    }
  };

  // جسم الشريط مشترك بين المسارين (الديناميكي والاحتياطي) — أرضية بطاقة صلبة ومحددة لمنع إجهاد الـ Compositor
  const renderBarBody = (tooltipSide: 'top' | 'bottom') => (
    <div className="bg-card border border-border/60 shadow-fluent-8 rounded-lg px-1 py-0.5 flex items-center gap-1 text-muted-foreground fluent-specular max-w-full overflow-x-auto">
      {/* وضع الكولاج - الخلية المحددة */}
      {hasSlotSection && selectedSlot && (
        <QuickBarSlotSection
          slot={selectedSlot}
          onOpenFileForSlot={handleOpenFileForSlot}
          isBusy={isFileDialogOpen}
          tooltipSide={tooltipSide}
        />
      )}

      {/* وضع التحديد المتعدد (Multi-Selection Mode) */}
      {hasMultiSection && (
        <QuickBarMultiSelectionSection selectedIds={selectedIds} tooltipSide={tooltipSide} />
      )}

      {/* وضع التعديل الحر - عنصر فردي */}
      {hasElementSection && selectedElement && (
        <QuickBarElementSection element={selectedElement} tooltipSide={tooltipSide} />
      )}

      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => selectElement(null)}
            className="coarse-touch-target h-7 w-7 p-0 rounded-md hover:bg-accent text-muted-foreground hover:text-foreground ms-0.5 cursor-pointer"
            aria-label="إلغاء التحديد"
          >
            <X className="w-3 h-3" weight="regular" />
          </Button>
        </TooltipTrigger>
        <TooltipContent side={tooltipSide}>إلغاء التحديد (Esc)</TooltipContent>
      </Tooltip>
    </div>
  );

  // 🧷 السقوط الآمن: تعذّر قياس الورقة (تركيبات اختبارية بلا editor-canvas،
  // أو الإطار الأول قبل القياس) → يُرسم الشريط مخفياً (invisible) في DOM
  // بدل الاختفاء التام (فلا تنكسر الاختبارات) وبدل الوميض فوق المساطر
  // قبل أول قياس — متى قِيست الورقة حلّ الشريط المموضع محله.
  if (!canvasBox || canvasBox.width < 2 || canvasBox.height < 2) {
    const legacyBar = (
      <div
        ref={attachBar}
        dir="rtl"
        data-testid="canvas-quick-bar"
        className="absolute top-3 left-1/2 -translate-x-1/2 z-(--z-quick-bar) pointer-events-auto no-print font-cairo select-none motion-safe:animate-in motion-safe:fade-in-50 motion-safe:slide-in-from-top-3 motion-safe:duration-200 max-w-[calc(100%-1.5rem)] invisible"
      >
        {renderBarBody('bottom')}
      </div>
    );
    return overlayHost ? createPortal(legacyBar, overlayHost) : legacyBar;
  }

  // 📐 صندوق المرساة (بكسل داخل الورقة): الخلية المحددة، أو الاتحاد المحيط
  // للعناصر المحددة (يشمل AABB بعد الدوران لكل عنصر)
  let anchor: AnchorBox | null = null;
  let topClearancePx = GAP_PX;
  let bottomClearancePx = GAP_PX;
  if (mode === 'collage' && canvasWidth > 0 && canvasHeight > 0) {
    // 📐 نفس هندسة المرسم بالضبط (collage-geometry) لكن بالبكسل الكانفسي،
    // ثم تُقاس إلى بكسل العرض — ويدعم الصندوق الاتحاد عند تحديد عدة خانات.
    const hasPhysicalLayout = isBakedCollageLayout(collageTemplate);
    const geo = getCollageGeometry(
      canvasWidth,
      canvasHeight,
      collageMargin,
      collageGap,
      hasPhysicalLayout,
    );
    const ids = selectedIds.length > 0 ? selectedIds : selectedId ? [selectedId] : [];
    const chosenSlots = slots.filter((s) => ids.includes(s.id));
    const targetSlots = chosenSlots.length > 0 ? chosenSlots : selectedSlot ? [selectedSlot] : [];
    if (targetSlots.length > 0) {
      const sx = canvasBox.width / canvasWidth;
      const sy = canvasBox.height / canvasHeight;
      anchor = targetSlots.reduce<AnchorBox | null>((acc, slot) => {
        const rect = getSlotRect(slot, geo);
        const box: AnchorBox = {
          left: rect.left * sx,
          top: rect.top * sy,
          width: Math.max(1, rect.width * sx),
          height: Math.max(1, rect.height * sy),
        };
        if (!acc) return box;
        const minX = Math.min(acc.left, box.left);
        const minY = Math.min(acc.top, box.top);
        return {
          left: minX,
          top: minY,
          width: Math.max(acc.left + acc.width, box.left + box.width) - minX,
          height: Math.max(acc.top + acc.height, box.top + box.height) - minY,
        };
      }, null);
      if (selectedSlot && selectedIds.length <= 1) {
        const availableDirs = getAvailableAdjacentSlotDirections(
          selectedSlot,
          slots,
          geo,
          collageGap,
          hasPhysicalLayout,
        );
        if (availableDirs.includes('top')) topClearancePx = GAP_PX + 24;
        if (availableDirs.includes('bottom')) bottomClearancePx = GAP_PX + 24;
      }
    }
  } else if (mode === 'single') {
    const chosen = selectedElements;
    if (chosen.length > 0 && canvasWidth > 0 && canvasHeight > 0) {
      const cw = canvasBox.width;
      const ch = canvasBox.height;
      anchor = chosen.reduce<AnchorBox | null>((acc, el) => {
        const box = pixelBoxOfElement(el, canvasWidth, canvasHeight, cw, ch);
        if (!acc) return box;
        const minX = Math.min(acc.left, box.left);
        const minY = Math.min(acc.top, box.top);
        return {
          left: minX,
          top: minY,
          width: Math.max(acc.left + acc.width, box.left + box.width) - minX,
          height: Math.max(acc.top + acc.height, box.top + box.height) - minY,
        };
      }, null);

      const allLocked = chosen.every((el) => el.locked);
      if (!allLocked) {
        // عندما يكون العنصر الفردي مقلوباً (قريباً من 180°)، يتجه مقبض التدوير للأسفل
        // بدلاً من الأعلى؛ وفي جميع الحالات الأخرى يتجه للأعلى فيتطلب خلوصاً علوياً.
        if (chosen.length === 1) {
          const rot = (((chosen[0].rotation ?? 0) % 360) + 360) % 360;
          const rotaterPointsDown = rot >= 135 && rot <= 225;
          if (rotaterPointsDown) {
            bottomClearancePx = GAP_PX + ROTATE_ANCHOR_CLEARANCE_PX;
          } else {
            topClearancePx = GAP_PX + ROTATE_ANCHOR_CLEARANCE_PX;
          }
        } else {
          topClearancePx = GAP_PX + ROTATE_ANCHOR_CLEARANCE_PX;
        }
      }
    }
  }

  if (!anchor) return null;

  const cw = canvasBox.width;
  const ch = canvasBox.height;
  const hostW = overlayHost?.clientWidth ?? 0;
  const hostH = overlayHost?.clientHeight ?? 0;
  const rulerInset = showRuler ? 20 : 0;
  const scrollbarInset = !printMode ? 20 : 0;
  const availableW =
    hostW > 48
      ? Math.max(120, hostW - rulerInset - scrollbarInset - 2 * EDGE_PX)
      : Math.max(120, cw - 2 * EDGE_PX);

  // 📐 التموضع: أفقي فوق منتصف المرساة مقصوصاً بالمساحة المرئية (لا يتقلص إلى
  // عرض بطاقة الهوية الضيقة عند وجود مساحة حول الورقة)؛ رأسي فوق المرساة أولاً.
  const barW = barSize.w;
  const barH = barSize.h;

  const effW = Math.min(barW, availableW);
  let barLeft = anchor.left + anchor.width / 2 - effW / 2;
  if (cw >= effW + 2 * EDGE_PX) {
    barLeft = Math.max(EDGE_PX, Math.min(barLeft, cw - effW - EDGE_PX));
  }

  let barTop = anchor.top - barH - topClearancePx;
  let originY: 'bottom' | 'top' = 'bottom';
  if (barTop < EDGE_PX) {
    const below = anchor.top + anchor.height + bottomClearancePx;
    if (below + barH <= ch - EDGE_PX) {
      barTop = below;
      originY = 'top';
    } else {
      barTop = EDGE_PX;
    }
  }

  // إزاحة الورقة داخل حاوية العناصر العائمة (مساطر + هوامش مساحة العمل)
  barLeft += canvasBox.left;
  barTop += canvasBox.top;

  // تثبيت الشريط داخل المنطقة المرئية للحاوية (بعيداً عن المساطر 20px وأشرطة التمرير 20px)
  if (hostW > 48 && hostH > 48) {
    const minHostLeft = rulerInset + EDGE_PX;
    const maxHostRight = hostW - scrollbarInset - EDGE_PX;
    const minHostTop = rulerInset + EDGE_PX;
    const maxHostBottom = hostH - scrollbarInset - EDGE_PX;
    barLeft = Math.max(minHostLeft, Math.min(barLeft, Math.max(minHostLeft, maxHostRight - effW)));
    barTop = Math.max(minHostTop, Math.min(barTop, Math.max(minHostTop, maxHostBottom - barH)));
  }

  const tooltipSide = originY === 'bottom' ? 'top' : 'bottom';

  const bar = (
    <div
      ref={attachBar}
      dir="rtl"
      data-testid="canvas-quick-bar"
      className="absolute z-(--z-quick-bar) pointer-events-auto no-print font-cairo select-none motion-safe:animate-in motion-safe:fade-in-50 motion-safe:duration-150"
      style={{
        left: `${barLeft}px`,
        top: `${barTop}px`,
        maxWidth: `${availableW}px`,
        transformOrigin: `${originY} center`,
      }}
    >
      {renderBarBody(tooltipSide)}
    </div>
  );

  // داخل لوح الكانفاس إن توفّر؛ وإلا يُرسم في مكانه (السقوط على حاوية الكانفاس
  // نفسها) — فلا يعتمد المكوّن على تركيبه في اللوح ليعمل.
  return overlayHost ? createPortal(bar, overlayHost) : bar;
});
