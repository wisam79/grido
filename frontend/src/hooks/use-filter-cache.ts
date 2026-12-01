import { useEffect, useCallback, useRef } from 'react';

import { useCanvasInteraction } from '@/lib/canvas/canvas-interaction-store';
import { isStageCaptureActive } from '@/lib/canvas/konva-export-utils';
import { useRenderQuality } from '@/lib/canvas/render-quality';
import { useEditorStore } from '@/lib/editor-store';
import { createLogger } from '@/lib/logger';

const logger = createLogger('use-filter-cache');

export interface CacheableKonvaNode {
  getStage?: () => { width: () => number; scaleX?: () => number } | null;
  width?: () => number;
  height?: () => number;
  isDragging?: () => boolean;
  getLayer?: () => { batchDraw: () => void } | null;
  on?: (events: string, callback: () => void) => unknown;
  off?: (events: string) => unknown;
  isCached?: () => boolean;
  clearCache?: () => void;
  cache?: (opts: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    pixelRatio: number;
  }) => void;
}

interface UseFilterCacheOptions {
  targetId?: string;
  nodeRef: React.RefObject<CacheableKonvaNode | null>;
  image: HTMLImageElement | HTMLCanvasElement | null | undefined;
  hasFilters: boolean;
  canvasWidth: number;
  /** Baked scene attributes, e.g. corner radius. Pixel filter values do not belong here. */
  sceneKey?: string | number;
  /** إبطال قصّ الصورة بأحداث العقدة، دون ربط الكاش بإحداثيات كل إطار. */
  observeCropChanges?: boolean;
}

const ZOOM_DEBOUNCE_MS = 120;
const CROP_DEBOUNCE_MS = 500;
const CROP_EVENTS =
  'cropXChange.filterCache cropYChange.filterCache cropWidthChange.filterCache cropHeightChange.filterCache widthChange.filterCache heightChange.filterCache';
// سقف بكسلات كاش العقدة الواحدة: عقدة 2480×3508 بنسبة 2.5 تعني 218 MiB —
// تكفي وحدها لإغراق VRAM. 24MP (≈96 MiB) تحافظ على حِدّة العرض بلا انفجار.
// H2b: القيمة هي الميزانية الإجمالية لأسطح الكاش الثلاثة (انظر pixelCapRatio
// أدناه) لا لمسح المشهد وحده.
const MAX_CACHE_PIXELS = 24_000_000;
// أرضية نسبة الكاش عند تجاوز العقدة نفسها الميزانية (حتى لا تنزل للصفر).
const MIN_CACHE_RATIO = 0.25;
// لا نعيد الكاش للتكبير إلا إذا زادت الحاجة عنه فعلياً بهامش 5%؛ التكبير
// الطفيف أو التصغير لا يستدعي إعادة خبز (النسخة الأكبر تخدم التصغير بأمان).
const ZOOM_UPGRADE_MARGIN = 1.05;

export function useFilterCache({
  targetId,
  nodeRef,
  image,
  hasFilters,
  canvasWidth,
  sceneKey,
  observeCropChanges = false,
}: UseFilterCacheOptions) {
  const isDraggingFilter = useRenderQuality((s) => {
    if (!s.isDraggingFilter) return false;
    if (!targetId || !s.draggingFilterId) return s.isDraggingFilter;
    if (s.draggingFilterId === targetId) return true;
    const selectedIds = useEditorStore.getState().selectedIds;
    return (
      selectedIds.length > 1 &&
      selectedIds.includes(targetId) &&
      selectedIds.includes(s.draggingFilterId)
    );
  });
  const zoomTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const forcePendingRef = useRef(false);
  const cropTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cropPendingRef = useRef(false);
  const cropObserverRef = useRef<{ node: CacheableKonvaNode; cleanup: () => void } | null>(null);
  const lastRatioRef = useRef(0);
  const lastDimsRef = useRef({ w: 0, h: 0 });
  const settingsRef = useRef({ canvasWidth, isDraggingFilter, hasFilters });
  const previousScene = useRef<{
    node: CacheableKonvaNode | null;
    image: UseFilterCacheOptions['image'];
    sceneKey: UseFilterCacheOptions['sceneKey'];
  } | null>(null);

  useEffect(() => {
    return () => {
      if (retryTimerRef.current !== null) clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
      forcePendingRef.current = false;
      cropObserverRef.current?.cleanup();
      cropObserverRef.current = null;
      previousScene.current = null;
    };
  }, []);

  const recache = useCallback(
    function recache(force = false): void {
      const node = nodeRef.current;
      if (!node) return;
      const { hasFilters, isDraggingFilter, canvasWidth } = settingsRef.current;
      const stage = node.getStage?.();
      const interaction = useCanvasInteraction.getState();
      if (
        isStageCaptureActive(stage) ||
        node.isDragging?.() ||
        interaction.isDragging ||
        interaction.isTransforming
      ) {
        // Retain forced scene/quality changes if a zoom request also arrives while blocked.
        forcePendingRef.current ||= force;
        if (retryTimerRef.current === null) {
          retryTimerRef.current = setTimeout(() => {
            retryTimerRef.current = null;
            recache();
          }, ZOOM_DEBOUNCE_MS);
        }
        return;
      }
      if (retryTimerRef.current !== null) {
        clearTimeout(retryTimerRef.current);
        retryTimerRef.current = null;
      }
      const rebuild = force || forcePendingRef.current;
      forcePendingRef.current = false;
      if (!hasFilters) {
        lastRatioRef.current = 0;
        lastDimsRef.current = { w: 0, h: 0 };
        if (node.isCached?.()) {
          node.clearCache?.();
          node.getLayer?.()?.batchDraw();
        }
        return;
      }
      // The crop observer already owns the deadline for this rebuild.
      if (cropPendingRef.current) return;
      const stageScaleX = stage && typeof stage.scaleX === 'function' ? stage.scaleX() : 0;
      const stageW = stage && typeof stage.width === 'function' ? stage.width() : 0;
      // 🛡️ في مسرح Konva بملء الحاوية (Option B)، يمثّل stage.scaleX() مقياس الورقة الفعلي
      // (displayW / canvasWidth) شاملاً التكبير. نعتمد عليه مباشرة، ونحتفظ بالمعادلة
      // الاحتياطية فقط للبيئات الوهمية (Mock Stages في الاختبارات).
      const cssZoom = useEditorStore.getState().canvasZoom;
      const zoom = cssZoom > 0 ? cssZoom : 1;
      const displayScale =
        stageScaleX > 0 ? stageScaleX : stageW > 0 ? (stageW * zoom) / Math.max(1, canvasWidth) : 1;
      const deviceRatio = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;

      const rawRatio = isDraggingFilter
        ? Math.max(0.25, Math.min(0.5, displayScale * deviceRatio * 0.3))
        : Math.max(0.75, Math.min(2.5, displayScale * deviceRatio * 1.2));

      const nodeW = typeof node.width === 'function' ? node.width() : 0;
      const nodeH = typeof node.height === 'function' ? node.height() : 0;

      // 🧮 H2b — سقف واعٍ بالأسطح: كاش Konva يحتفظ بثلاثة كانفسات دائمة لكل
      // عقدة (فحص node_modules/konva/lib/Node.js → cache() و
      // _getCachedSceneCanvas): مشهد عند pixelRatio r (W·H·r² بكسل)، وكانفس
      // فلتر بنفس نسبة r (W·H·r²)، وكانفس إصابة hit عند نسبة 1 (W·H بكسل).
      // الكلفة التقريبية = 4·W·H·(2r²+1) بايت (4 بايت/بكسل)، والميزانية
      // MAX_CACHE_PIXELS بكسل أي 4·MAX بايت — لذا نحل 4·W·H·(2r²+1) ≤ 4·MAX:
      //   r_max = sqrt((MAX/(W·H) − 1) / 2)
      // (الصيغة القديمة sqrt(MAX/(W·H)) كانت تحسب مسح المشهد وحده فتترك
      // كانفسي الفلتر والإصابة خارج الميزانية — لعقدة 2480×3508 كانت تسمح
      // بنسبة 1.66 بينما الميزانية الإجمالية تشترط ≤ 0.94).
      // العقد الأضخم من الميزانية نفسها تهبط إلى الأرضية MIN_CACHE_RATIO.
      let pixelCapRatio = rawRatio;
      if (nodeW > 0 && nodeH > 0) {
        const surfaceCap = Math.max(0, (MAX_CACHE_PIXELS / (nodeW * nodeH) - 1) / 2);
        pixelCapRatio = Math.max(MIN_CACHE_RATIO, Math.sqrt(surfaceCap));
      }
      const ratio = Math.max(MIN_CACHE_RATIO, Math.min(rawRatio, pixelCapRatio));

      // تجنّب إعادة الخبز عند تكبير طفيف: النسخة الحالية كافية بصرياً.
      // تغيّر أبعاد العقدة (تحجيم) يستوجب إعادة خبز مهما كانت النسبة.
      const previous = lastRatioRef.current;
      const dimsChanged = nodeW !== lastDimsRef.current.w || nodeH !== lastDimsRef.current.h;
      const needsUpgrade = ratio > previous * ZOOM_UPGRADE_MARGIN;
      if (!rebuild && previous > 0 && !needsUpgrade && !dimsChanged && node.isCached?.()) {
        return;
      }

      try {
        // Konva's cache() allocates fresh scene, filter and hit surfaces. Release
        // the old ones first to avoid briefly holding both sets in memory.
        node.clearCache?.();
        if (nodeW > 0 && nodeH > 0) {
          node.cache?.({ x: 0, y: 0, width: nodeW, height: nodeH, pixelRatio: ratio });
        } else {
          node.cache?.({ pixelRatio: ratio });
        }
        lastRatioRef.current = ratio;
        lastDimsRef.current = { w: nodeW, h: nodeH };
        node.getLayer?.()?.batchDraw();
      } catch (err) {
        logger.warn('Failed to cache Konva image', err);
      }
    },
    [nodeRef],
  );

  // React-Konva applies attrs via setAttrs. Its filter list and pixel filter
  // setters invalidate the filtered surface and request a draw; neither needs
  // to replay the scene or reallocate its cache surfaces.
  useEffect(() => {
    const previousSettings = settingsRef.current;
    settingsRef.current = { canvasWidth, isDraggingFilter, hasFilters };
    const node = nodeRef.current;
    const observedNode = observeCropChanges && hasFilters && node?.on ? node : null;
    // A wrapper can remount the Konva node without changing its image or attrs.
    if ((cropObserverRef.current?.node ?? null) !== observedNode) {
      cropObserverRef.current?.cleanup();
      cropObserverRef.current = null;
      if (observedNode?.on) {
        const settle = () => {
          cropTimerRef.current = null;
          if (!cropPendingRef.current) return;
          const interaction = useCanvasInteraction.getState();
          if (
            observedNode.isDragging?.() ||
            interaction.isDragging ||
            interaction.isTransforming ||
            isStageCaptureActive(observedNode.getStage?.())
          ) {
            cropTimerRef.current = setTimeout(settle, CROP_DEBOUNCE_MS);
            return;
          }
          cropPendingRef.current = false;
          recache(true);
        };
        const schedule = () => {
          if (cropTimerRef.current !== null) clearTimeout(cropTimerRef.current);
          cropTimerRef.current = setTimeout(settle, CROP_DEBOUNCE_MS);
        };
        const invalidate = () => {
          // Capture swaps crop attrs and manages its own cache transaction.
          if (isStageCaptureActive(observedNode.getStage?.())) return;
          cropPendingRef.current = true;
          if (observedNode.isCached?.()) observedNode.clearCache?.();
          observedNode.getLayer?.()?.batchDraw();
          schedule();
        };
        observedNode.on(CROP_EVENTS, invalidate);
        observedNode.on('dragstart.filterCache dragend.filterCache', invalidate);
        const unsubscribe = useCanvasInteraction.subscribe((state, previous) => {
          if (
            cropPendingRef.current &&
            (state.isDragging !== previous.isDragging ||
              state.isTransforming !== previous.isTransforming)
          ) {
            schedule();
          }
        });
        cropObserverRef.current = {
          node: observedNode,
          cleanup: () => {
            observedNode.off?.('.filterCache');
            unsubscribe();
            if (cropTimerRef.current !== null) clearTimeout(cropTimerRef.current);
            cropTimerRef.current = null;
            cropPendingRef.current = false;
          },
        };
      }
    }

    const previous = previousScene.current;
    previousScene.current = { node, image, sceneKey };
    if (
      !previous ||
      previous.node !== node ||
      previous.image !== image ||
      previous.sceneKey !== sceneKey ||
      previousSettings.hasFilters !== hasFilters ||
      previousSettings.isDraggingFilter !== isDraggingFilter ||
      previousSettings.canvasWidth !== canvasWidth
    ) {
      recache(true);
    }
  });

  // إعادة الكاش بعد استقرار التكبير (Debounce) — الاشتراك المباشر في الستور
  // يمنع إعادة تصيير كل العناصر عند كل خطوة تكبير
  useEffect(() => {
    if (!hasFilters) return;

    const unsubscribe = useEditorStore.subscribe((state, prevState) => {
      if (
        state.canvasZoom === prevState.canvasZoom &&
        state.canvasFitMode === prevState.canvasFitMode &&
        state.canvasWidth === prevState.canvasWidth &&
        state.canvasHeight === prevState.canvasHeight
      ) {
        return;
      }
      if (zoomTimerRef.current !== null) clearTimeout(zoomTimerRef.current);
      zoomTimerRef.current = setTimeout(() => {
        zoomTimerRef.current = null;
        recache();
      }, ZOOM_DEBOUNCE_MS);
    });

    return () => {
      unsubscribe();
      if (zoomTimerRef.current !== null) clearTimeout(zoomTimerRef.current);
      zoomTimerRef.current = null;
    };
  }, [hasFilters, recache]);

  // يُعاد للمستدعي لإعادة الكاش صراحةً بعد استقرار التحجيم (onTransformEnd)
  // بدل تضمين الأبعاد في filterKey الذي كان يعيد الكاش المكلف أثناء كل تحجيم
  return recache;
}
