import React, { lazy, Suspense, useRef, useState, useEffect, useMemo, useCallback } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { OpenFile, SaveImageFromBase64 } from '@bindings/grido/app';

import { requestStickerReedit } from '@/components/editor/dialogs/sticker-reedit-bus';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/huge-icon';
import { Image as ImageIcon, SquaresFour, UploadSimple } from '@/components/ui/icons';
import { guideCenter, guideEdge } from '@/lib/canvas/canvas-colors';
import { useCanvasInteraction } from '@/lib/canvas/canvas-interaction-store';
import {
  getCollageGeometry,
  getSlotRect,
  isBakedCollageLayout,
} from '@/lib/canvas/collage-geometry';
import { getElementVisualBox } from '@/lib/canvas/element-geometry';
import { commitImageElementCrop } from '@/lib/canvas/image-crop-commit';
import { DEFAULT_DPI, formatGuideMeasurement, pxToMm } from '@/lib/canvas/units';
import { useEditorStore } from '@/lib/editor-store';
import { getDocumentSession } from '@/lib/io/document-session';
import { ensureSlotCompatibleSource } from '@/lib/io/svg-slot-compat';
import { createLogger } from '@/lib/logger';
import { publishCanvasFitStatus } from '@/lib/ui/canvas-fit-status';
import { wailsIsDesktop } from '@/lib/wails-env';

import { CanvasBleedGuides } from './canvas-bleed-guides';
import { CanvasContextMenu } from './canvas-context-menu';
import { CanvasQuickBar } from './canvas-quick-bar';
import { ViewportFixedRulersHeader, ViewportFixedRulersSidebar } from './canvas-rulers';
import { CanvasVerticalScrollbar, CanvasScrollbarsBottomBar } from './canvas-scrollbars';
import { ImageCropOverlay } from './image-crop-overlay';
import { TextEditingOverlay } from './text-editing-overlay';
import { useCanvasViewport } from './use-canvas-viewport';
import { useImageDrop } from './use-image-drop';
import { useRulerMetricsPreview } from './use-ruler-metrics';
import { useUserGuides, snapGuidePosToPixel } from './use-user-guides';
import { KonvaCanvas } from '../konva/konva-canvas';

import type { ContextMenuPosition, ContextMenuTarget } from './context-menu';
import type { SnapGuide } from '@/lib/canvas/snap-utils';
import type { CanvasElement, ImageElement } from '@/lib/editor-store';
import type Konva from 'konva';
import type { KonvaEventObject } from 'konva/lib/Node';

const logger = createLogger('editor-canvas');

const CropDialog = lazy(() =>
  import('../dialogs/crop-dialog').then((module) => ({ default: module.CropDialog })),
);

/**
 * 🧭 عزل خطوط المحاذاة الذكية في مكوّن مستقل لمنع إعادة رندر شجرة الكانفاس الأب
 * عند ظهور أو اختفاء خطوط المحاذاة أثناء سحب العناصر.
 */
const CanvasActiveSnapGuides = React.memo(function CanvasActiveSnapGuides({
  printMode,
}: {
  printMode: boolean;
}) {
  const activeGuides = useCanvasInteraction((s) => s.activeGuides);
  if (printMode || activeGuides.length === 0) return null;

  return (
    <>
      {activeGuides.map((guide, idx) => {
        const isCenter = Math.abs(guide.coord - 0.5) < 0.005;
        const color = isCenter ? guideCenter() : guideEdge();
        return (
          <div
            key={`${guide.type}-${guide.coord}-${idx}`}
            className="absolute pointer-events-none z-(--z-canvas-guides) transition-opacity duration-75"
            style={{
              left: guide.type === 'v' ? `${guide.coord * 100}%` : 0,
              top: guide.type === 'h' ? `${guide.coord * 100}%` : 0,
              width: guide.type === 'v' ? '1px' : '100%',
              height: guide.type === 'h' ? '1px' : '100%',
              backgroundColor: color,
            }}
          />
        );
      })}
    </>
  );
});

const CanvasDropHighlightOverlay = React.memo(function CanvasDropHighlightOverlay({
  printMode,
  isDraggingOverCanvas,
  mode,
  dropTargetSlotId,
  slots,
  canvasWidth,
  canvasHeight,
  displayW,
  displayH,
  collageMargin,
  collageGap,
  collageTemplate,
}: {
  printMode: boolean;
  isDraggingOverCanvas: boolean;
  mode: 'single' | 'collage';
  dropTargetSlotId: string | null;
  slots: ReturnType<typeof useEditorStore.getState>['slots'];
  canvasWidth: number;
  canvasHeight: number;
  displayW: number;
  displayH: number;
  collageMargin: number;
  collageGap: number;
  collageTemplate: ReturnType<typeof useEditorStore.getState>['collageTemplate'];
}) {
  const dropTargetShapeId = useCanvasInteraction((s) => s.dropTargetShapeId);
  if (printMode || !isDraggingOverCanvas) return null;

  if (mode === 'collage' && dropTargetSlotId && canvasWidth > 0 && canvasHeight > 0) {
    const targetSlot = slots.find((slot) => slot.id === dropTargetSlotId);
    if (targetSlot) {
      const geometry = getCollageGeometry(
        canvasWidth,
        canvasHeight,
        collageMargin,
        collageGap,
        isBakedCollageLayout(collageTemplate),
      );
      const rect = getSlotRect(targetSlot, geometry);
      const scaleX = displayW / canvasWidth;
      const scaleY = displayH / canvasHeight;
      return (
        <div
          dir="rtl"
          className="absolute pointer-events-none z-(--z-canvas-overlay) border-2 border-dashed border-primary bg-primary/15 rounded-md flex items-center justify-center p-2"
          style={{
            left: rect.left * scaleX,
            top: rect.top * scaleY,
            width: rect.width * scaleX,
            height: rect.height * scaleY,
          }}
        >
          <span className="bg-card/95 border border-primary/40 shadow-fluent-8 rounded-full px-3 py-1 text-mini font-bold text-primary font-cairo whitespace-nowrap">
            إفلات الصورة في هذه الخانة
          </span>
        </div>
      );
    }
  }

  if (mode === 'single' && dropTargetShapeId) return null;

  return (
    <div
      dir="rtl"
      className="absolute inset-0 pointer-events-none z-(--z-canvas-overlay) border-2 border-dashed border-primary bg-primary/10 rounded-md flex items-center justify-center"
    >
      <div className="flex items-center gap-2 bg-card/95 border border-primary/40 shadow-fluent-8 rounded-full px-4 py-1.5 text-xs font-bold text-primary font-cairo">
        <UploadSimple aria-hidden="true" className="w-4 h-4 shrink-0" weight="bold" />
        <span>أفلت الصور هنا للإدراج</span>
      </div>
    </div>
  );
});

export interface EditorCanvasProps {
  printMode?: boolean;
  onOpenFile?: () => void;
  onOpenTemplates?: () => void;
}

export const EditorCanvas = React.memo(
  React.forwardRef<HTMLDivElement, EditorCanvasProps>(function EditorCanvas(
    { printMode = false, onOpenFile, onOpenTemplates },
    ref,
  ) {
    const containerRef = useRef<HTMLDivElement>(null);
    const innerRef = useRef<HTMLDivElement>(null);

    const lastDblClickRef = useRef<number>(0);
    const isMountedRef = useRef(true);
    useEffect(() => {
      isMountedRef.current = true;
      return () => {
        isMountedRef.current = false;
        useCanvasInteraction.getState().setCroppingElementId(null);
      };
    }, []);
    const croppingElementId = useCanvasInteraction((s) => s.croppingElementId);
    const setActiveGuides = useCallback(
      (guides: SnapGuide[]) => useCanvasInteraction.getState().setActiveGuides(guides),
      [],
    );

    const [contextMenu, setContextMenu] = useState<{
      position: ContextMenuPosition;
      target: ContextMenuTarget;
    } | null>(null);
    const [cropTarget, setCropTarget] = useState<{
      elementId: string;
      session: number;
    } | null>(null);

    // وحدة المساطر والخطوط الإرشادية من الـ Store
    const {
      rulerUnit,
      setRulerUnit,
      userGuides,
      showUserGuides,
      lockUserGuides,
      clearUserGuides,
      setShowUserGuides,
      setLockUserGuides,
    } = useEditorStore(
      useShallow((state) => ({
        rulerUnit: state.rulerUnit,
        setRulerUnit: state.setRulerUnit,
        userGuides: state.userGuides,
        showUserGuides: state.showUserGuides,
        lockUserGuides: state.lockUserGuides,
        clearUserGuides: state.clearUserGuides,
        setShowUserGuides: state.setShowUserGuides,
        setLockUserGuides: state.setLockUserGuides,
      })),
    );

    // 🛡️ تقسيم الاشتراك: الدوال (هويات ثابتة أبداً) منفصلة عن الحالة
    const { selectElement, setEditingTextId, updateElement, pushHistory } = useEditorStore(
      useShallow((state) => ({
        selectElement: state.selectElement,
        setEditingTextId: state.setEditingTextId,
        updateElement: state.updateElement,
        pushHistory: state.pushHistory,
      })),
    );

    // 🛡️ تقسيم الاشتراكات: كل حقل في اشتراك مستقل حتى لا يُعاد رسم المكون
    // بسبب تغيير حقل واحد (مثل canvasZoom عند الزوم) — يقرأ من الذاكرة مباشرة فيعيد
    // الحسابات فقط، ولا يُلوّث باقي الـ sub-tree
    const mode = useEditorStore((s) => s.mode);
    const elements = useEditorStore((s) => s.elements);
    const slots = useEditorStore((s) => s.slots);
    const selectedId = useEditorStore((s) => s.selectedId);
    const selectedIds = useEditorStore((s) => s.selectedIds);
    const editingTextId = useEditorStore((s) => s.editingTextId);
    const canvasWidth = useEditorStore((s) => s.canvasWidth);
    const canvasHeight = useEditorStore((s) => s.canvasHeight);
    const showRuler = useEditorStore((s) => s.showRuler);
    const template = useEditorStore((s) => s.template);
    const printSettings = useEditorStore((s) => s.printSettings);
    const collageMargin = useEditorStore((s) => s.collageMargin);
    const collageGap = useEditorStore((s) => s.collageGap);
    const collageTemplate = useEditorStore((s) => s.collageTemplate);

    // 🧭 محرك Viewport الكانفاس الحقيقي (Option B: Full-Viewport Konva Stage)
    const {
      viewportSize,
      stagePos,
      displayW,
      displayH,
      stageScale,
      resolvedFitMode,
      leftoverRatio,
      viewIntent,
      isPanning,
      setStagePos,
      resetPan,
      flushViewport,
    } = useCanvasViewport(containerRef, innerRef);

    // 🧭 معالجات التمرير للأشرطة الجانبية والسفلية
    const handleScrollX = useCallback(
      (newX: number) => {
        setStagePos((prev) => ({ x: newX, y: prev.y }));
      },
      [setStagePos],
    );

    const handleScrollY = useCallback(
      (newY: number) => {
        setStagePos((prev) => ({ x: prev.x, y: newY }));
      },
      [setStagePos],
    );

    const handleResetPan = useCallback(() => {
      resetPan();
    }, [resetPan]);

    // 🧭 حركة مؤشر الفأرة على المساطر
    const { handleWorkspaceMouseMove, handleWorkspaceMouseLeave } = useRulerMetricsPreview(
      containerRef,
      { showRuler, printMode },
    );

    // يُنشر الوضع الفعّل ونسبة الفراغ لشريط العرض في التذييل (خارج شجرة الكانفاس)
    useEffect(() => {
      publishCanvasFitStatus({ resolved: resolvedFitMode, leftoverRatio, intent: viewIntent });
    }, [resolvedFitMode, leftoverRatio, viewIntent]);

    // 🧭 الخطوط الإرشادية (كانت مضمّنة في هذا الملف)
    const { dragGuideState, setDragGuideState, handleStartDragHGuide, handleStartDragVGuide } =
      useUserGuides(innerRef, displayW, displayH, printMode, elements);

    // 🧭 منطق إسقاط الصور (كان مضمّناً في هذا الملف)
    const {
      isLoading,
      isDraggingOverCanvas,
      dropTargetSlotId,
      setIsLoading,
      handleDragOver,
      handleDragLeave,
      handleDrop,
    } = useImageDrop(innerRef, !printMode);

    const widthMM = useMemo(() => {
      if (mode === 'single' && template) return template.widthMM;
      return pxToMm(canvasWidth, printSettings?.dpi || DEFAULT_DPI);
    }, [mode, template, canvasWidth, printSettings]);

    const heightMM = useMemo(() => {
      if (mode === 'single' && template) return template.heightMM;
      return pxToMm(canvasHeight, printSettings?.dpi || DEFAULT_DPI);
    }, [mode, template, canvasHeight, printSettings]);

    const marginPxX = useMemo(() => {
      if (
        mode === 'collage' &&
        typeof collageMargin === 'number' &&
        collageMargin > 0 &&
        canvasWidth > 0
      ) {
        return (collageMargin / canvasWidth) * displayW;
      }
      if (printSettings?.marginMM && widthMM > 0) {
        return (printSettings.marginMM / widthMM) * displayW;
      }
      return 0;
    }, [mode, collageMargin, canvasWidth, displayW, printSettings?.marginMM, widthMM]);

    const marginPxY = useMemo(() => {
      if (
        mode === 'collage' &&
        typeof collageMargin === 'number' &&
        collageMargin > 0 &&
        canvasHeight > 0
      ) {
        return (collageMargin / canvasHeight) * displayH;
      }
      if (printSettings?.marginMM && heightMM > 0) {
        return (printSettings.marginMM / heightMM) * displayH;
      }
      return 0;
    }, [mode, collageMargin, canvasHeight, displayH, printSettings?.marginMM, heightMM]);

    const { hSelectionBounds, vSelectionBounds } = useMemo(() => {
      if (
        !showRuler ||
        printMode ||
        displayW <= 0 ||
        displayH <= 0 ||
        canvasWidth <= 0 ||
        canvasHeight <= 0
      ) {
        return { hSelectionBounds: null, vSelectionBounds: null };
      }
      const activeIds = selectedIds.length > 0 ? selectedIds : selectedId ? [selectedId] : [];
      if (activeIds.length === 0) {
        return { hSelectionBounds: null, vSelectionBounds: null };
      }

      let minX = Number.POSITIVE_INFINITY;
      let minY = Number.POSITIVE_INFINITY;
      let maxX = Number.NEGATIVE_INFINITY;
      let maxY = Number.NEGATIVE_INFINITY;

      if (mode === 'collage') {
        const hasPhysicalLayout = isBakedCollageLayout(collageTemplate);
        const geo = getCollageGeometry(
          canvasWidth,
          canvasHeight,
          collageMargin,
          collageGap,
          hasPhysicalLayout,
        );
        const sx = displayW / canvasWidth;
        const sy = displayH / canvasHeight;
        for (const slot of slots) {
          if (!activeIds.includes(slot.id)) continue;
          const rect = getSlotRect(slot, geo);
          minX = Math.min(minX, rect.left * sx);
          minY = Math.min(minY, rect.top * sy);
          maxX = Math.max(maxX, (rect.left + rect.width) * sx);
          maxY = Math.max(maxY, (rect.top + rect.height) * sy);
        }
      } else {
        for (const el of elements) {
          if (!activeIds.includes(el.id)) continue;
          const vb = getElementVisualBox(el, canvasWidth, canvasHeight);
          minX = Math.min(minX, vb.x * displayW);
          minY = Math.min(minY, vb.y * displayH);
          maxX = Math.max(maxX, (vb.x + vb.width) * displayW);
          maxY = Math.max(maxY, (vb.y + vb.height) * displayH);
        }
      }

      if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
        return { hSelectionBounds: null, vSelectionBounds: null };
      }
      return {
        hSelectionBounds: { startPx: stagePos.x + minX, lengthPx: Math.max(1, maxX - minX) },
        vSelectionBounds: { startPx: stagePos.y + minY, lengthPx: Math.max(1, maxY - minY) },
      };
    }, [
      showRuler,
      printMode,
      displayW,
      displayH,
      canvasWidth,
      canvasHeight,
      selectedIds,
      selectedId,
      mode,
      collageTemplate,
      collageMargin,
      collageGap,
      slots,
      elements,
      stagePos.x,
      stagePos.y,
    ]);

    const cropElement: ImageElement | null = (() => {
      if (!cropTarget || printMode || mode !== 'single') return null;
      if (getDocumentSession() !== cropTarget.session) return null;
      const found = elements.find((item) => item.id === cropTarget.elementId);
      if (!found || found.type !== 'image' || !found.imageSrc || found.locked) return null;
      return found;
    })();

    if (cropTarget && !cropElement) {
      setCropTarget(null);
    }

    const handleOpenAdvancedCrop = useCallback((elementId: string) => {
      setCropTarget({ elementId, session: getDocumentSession() });
    }, []);

    const handleDoubleClick = useCallback(
      (el: CanvasElement) => {
        if (printMode || isLoading) return;
        // العنصر المقفل لا يُحرَّر بالنقر المزدوج — السحب والـ Transformer يحترمان القفل أيضاً
        if (el.locked) return;
        if (el.type === 'image') {
          if (el.stickerSource) {
            requestStickerReedit(el.id);
          } else if (el.imageSrc) {
            flushViewport();
            selectElement(el.id);
            useCanvasInteraction.getState().setCroppingElementId(el.id);
          }
        } else if (el.type === 'text') {
          flushViewport();
          setEditingTextId(el.id);
        }
      },
      [printMode, isLoading, selectElement, setEditingTextId, flushViewport],
    );

    const handleSlotClick = useCallback(
      (slotId: string, additive: boolean) => {
        if (printMode) return;
        const state = useEditorStore.getState();
        if (additive) {
          const next = state.selectedIds.includes(slotId)
            ? state.selectedIds.filter((id) => id !== slotId)
            : [
                ...state.selectedIds.filter((id) => state.slots.some((slot) => slot.id === id)),
                slotId,
              ];
          state.setSelectedIds(next);
        } else {
          state.setSelectedIds([slotId]);
        }
      },
      [printMode],
    );

    const handleSlotDblClick = useCallback(
      async (slotId: string) => {
        if (printMode || isLoading) return;
        const now = Date.now();
        if (now - lastDblClickRef.current < 200) return;
        lastDblClickRef.current = now;
        try {
          setIsLoading(true);
          const b64 = await OpenFile();
          if (b64) {
            const isWailsDesktop = wailsIsDesktop();
            let srcToUse = b64;
            if (isWailsDesktop && b64.startsWith('data:image/')) {
              try {
                const localPath = await SaveImageFromBase64(b64);
                if (localPath) srcToUse = localPath;
              } catch (e) {
                logger.error('Failed to save image locally:', e);
              }
            }
            const slotSrc = await ensureSlotCompatibleSource(srcToUse);
            useEditorStore.getState().setSlotImage(slotId, slotSrc);
          }
        } catch (err) {
          logger.error('Open file error:', err);
        } finally {
          setIsLoading(false);
        }
      },
      [printMode, isLoading, setIsLoading],
    );

    const handleCanvasContextMenu = useCallback(
      (e: KonvaEventObject<MouseEvent>) => {
        if (printMode) return;
        const evt = e.evt;
        if (!evt) return;

        const x = evt.clientX;
        const y = evt.clientY;

        let targetType: 'element' | 'slot' | 'canvas' = 'canvas';
        let targetId: string | null = null;

        const node = e.target;
        const stage = node.getStage();
        const isBackground = node === stage || node.hasName('bg-rect');

        if (!isBackground) {
          if (mode === 'single') {
            const elNode =
              typeof node.findAncestor === 'function'
                ? node.findAncestor((n: Konva.Node) => !!n.id(), true)
                : null;
            const id = elNode?.id() || node.id() || (node.attrs as { id?: string } | undefined)?.id;
            if (id) {
              targetType = 'element';
              targetId = id;
              const currentSelectedIds = useEditorStore.getState().selectedIds;
              if (!currentSelectedIds.includes(id)) {
                selectElement(id);
              }
            }
          } else if (mode === 'collage') {
            const parentGroup =
              typeof node.findAncestor === 'function'
                ? node.findAncestor((n: Konva.Node) => !!n.id() && n.id().startsWith('slot-'), true)
                : null;
            if (parentGroup) {
              targetType = 'slot';
              targetId = parentGroup.id().replace('slot-', '');
              const currentSelectedIds = useEditorStore.getState().selectedIds;
              if (!currentSelectedIds.includes(targetId)) {
                selectElement(targetId);
              }
            }
          }
        }

        setContextMenu({
          position: { x, y },
          target: { type: targetType, id: targetId },
        });
      },
      [printMode, mode, selectElement],
    );

    const sortedElements = useMemo(
      () => [...elements].sort((a, b) => a.zIndex - b.zIndex),
      [elements],
    );

    return (
      <div
        className="absolute inset-0 flex flex-col bg-muted/40 overflow-hidden select-none"
        dir="ltr"
      >
        <ViewportFixedRulersHeader
          showRuler={showRuler}
          printMode={printMode}
          viewportWidth={viewportSize.w}
          originX={stagePos.x}
          displayW={displayW}
          widthMM={widthMM}
          canvasPxW={canvasWidth}
          rulerUnit={rulerUnit}
          marginPxX={marginPxX}
          hSelectionBounds={hSelectionBounds}
          onChangeRulerUnit={setRulerUnit}
          onStartDragHGuide={handleStartDragHGuide}
          onClearGuides={clearUserGuides}
          hasGuides={userGuides.length > 0}
          showUserGuides={showUserGuides}
          onToggleShowGuides={() => setShowUserGuides(!showUserGuides)}
          lockUserGuides={lockUserGuides}
          onToggleLockGuides={() => setLockUserGuides(!lockUserGuides)}
        />

        <div className="flex flex-1 min-h-0 overflow-hidden relative" dir="ltr">
          <ViewportFixedRulersSidebar
            showRuler={showRuler}
            printMode={printMode}
            viewportHeight={viewportSize.h}
            originY={stagePos.y}
            displayH={displayH}
            heightMM={heightMM}
            canvasPxH={canvasHeight}
            rulerUnit={rulerUnit}
            marginPxY={marginPxY}
            vSelectionBounds={vSelectionBounds}
            onStartDragVGuide={handleStartDragVGuide}
            lockUserGuides={lockUserGuides}
          />

          <div
            ref={(node) => {
              (containerRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
              if (typeof ref === 'function') {
                ref(node);
              } else if (ref && 'current' in ref) {
                (ref as React.MutableRefObject<HTMLDivElement | null>).current = node;
              }
            }}
            className="flex-1 overflow-hidden canvas-viewport workspace-grid relative select-none"
            onMouseMove={handleWorkspaceMouseMove}
            onMouseLeave={handleWorkspaceMouseLeave}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
          >
            {/* 1. مسرح Konva يملأ مساحة العرض بنسبة 100% */}
            {(mode === 'collage' || mode === 'single') && (
              <KonvaCanvas
                viewportW={viewportSize.w}
                viewportH={viewportSize.h}
                stagePos={stagePos}
                stageScale={stageScale}
                displayW={displayW}
                displayH={displayH}
                sortedElements={sortedElements}
                handleDoubleClick={handleDoubleClick}
                setActiveGuides={setActiveGuides}
                handleSlotClick={handleSlotClick}
                handleSlotDblClick={handleSlotDblClick}
                onContextMenu={handleCanvasContextMenu}
              />
            )}

            {/* 2. غلاف عناصر HTML الطافية فوق الورقة (Text Editing, Overlays, User Guides) */}
            <div
              ref={innerRef}
              id="canvas-area"
              data-fit-mode={resolvedFitMode}
              data-view-intent={viewIntent}
              className="absolute pointer-events-none"
              style={{
                left: 0,
                top: 0,
                width: displayW,
                height: displayH,
                transform: `translate3d(${stagePos.x}px, ${stagePos.y}px, 0) scale(1)`,
                transformOrigin: '0 0',
                willChange: isPanning ? 'transform' : 'auto',
              }}
            >
              {isLoading && (
                <div
                  dir="rtl"
                  role="status"
                  aria-live="polite"
                  className="absolute inset-0 z-(--z-canvas-overlay) flex flex-col items-center justify-center fluent-smoke-backdrop rounded-md gap-2 pointer-events-auto"
                >
                  <Spinner className="w-8 h-8 text-primary" size={32} />
                  <span className="text-xs font-bold text-primary-foreground font-cairo">
                    جاري تجهيز الصورة ...
                  </span>
                </div>
              )}

              <CanvasDropHighlightOverlay
                printMode={printMode}
                isDraggingOverCanvas={isDraggingOverCanvas}
                mode={mode}
                dropTargetSlotId={dropTargetSlotId}
                slots={slots}
                canvasWidth={canvasWidth}
                canvasHeight={canvasHeight}
                displayW={displayW}
                displayH={displayH}
                collageMargin={collageMargin}
                collageGap={collageGap}
                collageTemplate={collageTemplate}
              />

              {!printMode &&
                mode === 'single' &&
                elements.length === 0 &&
                !isLoading &&
                !isDraggingOverCanvas &&
                (onOpenFile || onOpenTemplates) && (
                  <div
                    dir="rtl"
                    className="absolute inset-0 z-(--z-canvas-overlay) flex items-center justify-center pointer-events-none p-4"
                  >
                    <div className="pointer-events-auto max-w-[290px] rounded-xl border border-border/70 bg-card/92 backdrop-blur-md shadow-fluent-8 px-5 py-4 text-center font-cairo">
                      <div className="mx-auto mb-2 flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                        <ImageIcon aria-hidden="true" className="w-5 h-5" weight="duotone" />
                      </div>
                      <p className="text-sm font-bold text-foreground">مساحة عمل فارغة</p>
                      <p className="mt-1 text-mini text-muted-foreground leading-relaxed">
                        اسحب صوراً هنا أو ابدأ بإدراج صورة أو اختيار قالب
                      </p>
                      <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                        {onOpenFile && (
                          <Button size="sm" onClick={onOpenFile} className="gap-1.5 cursor-pointer">
                            <UploadSimple aria-hidden="true" className="w-3.5 h-3.5" />
                            <span>إدراج صورة</span>
                          </Button>
                        )}
                        {onOpenTemplates && (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={onOpenTemplates}
                            className="gap-1.5 cursor-pointer"
                          >
                            <SquaresFour aria-hidden="true" className="w-3.5 h-3.5" />
                            <span>اختيار قالب</span>
                          </Button>
                        )}
                      </div>
                    </div>
                  </div>
                )}

              <CanvasContextMenu
                contextMenu={contextMenu}
                printMode={printMode}
                onClose={() => setContextMenu(null)}
              />

              {/* الشريط السريع الموحد العائم فوق العنصر/الخلية المحددة */}
              <CanvasQuickBar printMode={printMode} isContextMenuOpen={contextMenu !== null} />

              {/* 🧭 خطوط المستخدم الإرشادية التفاعلية (User Guidelines) */}
              {!printMode &&
                showUserGuides &&
                userGuides.map((guide) => {
                  const isH = guide.type === 'h';
                  const isCurrentlyDragging = dragGuideState?.guideId === guide.id;
                  if (isCurrentlyDragging) return null;

                  return (
                    <div
                      key={guide.id}
                      title={
                        lockUserGuides
                          ? 'خط إرشادي مقفل — افتح القفل من قائمة المسطرة'
                          : 'خط إرشادي: اسحب للتحريك أو انقر مرتين للحذف'
                      }
                      role="separator"
                      aria-orientation={isH ? 'horizontal' : 'vertical'}
                      onPointerDown={(e) => {
                        if (lockUserGuides) return;
                        e.stopPropagation();
                        setDragGuideState({
                          type: guide.type,
                          pos: guide.pos,
                          guideId: guide.id,
                        });
                      }}
                      onDoubleClick={(e) => {
                        if (lockUserGuides) return;
                        e.stopPropagation();
                        useEditorStore.getState().removeUserGuide(guide.id);
                      }}
                      // ltr-island موثقة (عقد الاتجاه): مقابض الأدلة داخل إحداثيات
                      // الكانفس LTR فالفيزيائي -ml-2 صحيح ولا يُحوَّل لمنطقي.
                      className={`absolute z-(--z-canvas-overlay) pointer-events-auto group transition-colors select-none ${
                        isH
                          ? 'left-0 right-0 h-4 -mt-2 flex items-center'
                          : 'top-0 bottom-0 w-4 -ml-2 flex justify-center'
                      } ${
                        lockUserGuides
                          ? 'cursor-default'
                          : isH
                            ? 'cursor-ns-resize'
                            : 'cursor-ew-resize'
                      }`}
                      style={{
                        [isH ? 'top' : 'left']:
                          `${snapGuidePosToPixel(guide.pos, isH ? displayH : displayW) * 100}%`,
                      }}
                    >
                      <div
                        className={`transition-colors ${
                          lockUserGuides ? 'bg-warning/70' : 'bg-primary'
                        } ${
                          isH
                            ? 'w-full h-[1px] group-hover:h-[2px]'
                            : 'h-full w-[1px] group-hover:w-[2px]'
                        }`}
                      />
                      {/* شارة القياس عند التحويم */}
                      <div
                        className={`absolute hidden group-hover:flex items-center px-1.5 py-0.5 rounded-md ${
                          lockUserGuides
                            ? 'bg-warning text-warning-foreground'
                            : 'bg-primary-action text-primary-foreground'
                        } font-mono text-micro font-bold shadow-fluent-8 z-(--z-canvas-guides) pointer-events-none ${
                          isH ? 'left-3 -top-5' : 'top-3 left-2'
                        }`}
                      >
                        {formatGuideMeasurement(
                          guide.pos,
                          isH,
                          rulerUnit,
                          widthMM,
                          heightMM,
                          canvasWidth,
                          canvasHeight,
                        )}
                        {lockUserGuides && ' (مقفلة)'}
                      </div>
                    </div>
                  );
                })}

              {/* 🧭 خطوط المحاذاة الذكية أثناء التحريك معزولة في مكوّن مستقل */}
              <CanvasActiveSnapGuides printMode={printMode} />

              <TextEditingOverlay
                key={editingTextId || 'none'}
                printMode={printMode}
                editingTextId={editingTextId}
                elements={elements}
                displayW={displayW}
                displayH={displayH}
                canvasWidth={canvasWidth}
                canvasHeight={canvasHeight}
                updateElement={updateElement}
                pushHistory={pushHistory}
                setEditingTextId={setEditingTextId}
              />

              <ImageCropOverlay
                key={`crop-${croppingElementId || 'none'}`}
                printMode={printMode}
                croppingElementId={croppingElementId}
                elements={elements}
                displayW={displayW}
                displayH={displayH}
                canvasWidth={canvasWidth}
                canvasHeight={canvasHeight}
                updateElement={updateElement}
                pushHistory={pushHistory}
                onOpenAdvancedCrop={handleOpenAdvancedCrop}
              />

              {/* خطوط وهوامش النزيف والقص والأمان للمطابع (طافية حول ورقة الكانفس) */}
              {!printMode && <CanvasBleedGuides displayW={displayW} displayH={displayH} />}

              {/* 🧭 خط السحب الإرشادي المباشر */}
              {!printMode && dragGuideState && (
                <div
                  className={`absolute z-(--z-canvas-guides) pointer-events-none select-none ${
                    dragGuideState.type === 'h'
                      ? 'left-0 right-0 h-[1px] bg-primary flex items-center'
                      : 'top-0 bottom-0 w-[1px] bg-primary flex justify-center'
                  }`}
                  style={{
                    [dragGuideState.type === 'h' ? 'top' : 'left']:
                      `${snapGuidePosToPixel(dragGuideState.pos, dragGuideState.type === 'h' ? displayH : displayW) * 100}%`,
                  }}
                >
                  <div
                    className={`absolute flex items-center px-1.5 py-0.5 rounded-md bg-primary-action text-primary-foreground font-mono text-micro font-bold shadow-fluent-8 ${
                      dragGuideState.type === 'h' ? 'left-3 -top-5' : 'top-3 left-2'
                    }`}
                  >
                    {formatGuideMeasurement(
                      dragGuideState.pos,
                      dragGuideState.type === 'h',
                      rulerUnit,
                      widthMM,
                      heightMM,
                      canvasWidth,
                      canvasHeight,
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* 🧭 شريط التمرير الرأسي مستقل عن إظهار المساطر */}
          {!printMode && (
            <CanvasVerticalScrollbar
              viewportHeight={viewportSize.h}
              viewportWidth={viewportSize.w}
              displayW={displayW}
              displayH={displayH}
              stagePosY={stagePos.y}
              onScrollY={handleScrollY}
            />
          )}
        </div>

        {/* 🧭 شريط التمرير الأفقي والزاويتان مستقل عن إظهار المساطر */}
        {!printMode && (
          <CanvasScrollbarsBottomBar
            viewportWidth={viewportSize.w}
            viewportHeight={viewportSize.h}
            displayW={displayW}
            displayH={displayH}
            stagePosX={stagePos.x}
            onScrollX={handleScrollX}
            onResetPan={handleResetPan}
            showRuler={showRuler}
          />
        )}

        {cropElement?.imageSrc && (
          <Suspense fallback={null}>
            <CropDialog
              open={true}
              onOpenChange={(open) => {
                if (!open) setCropTarget(null);
              }}
              imageSrc={cropElement.imageSrc}
              originalImageSrc={cropElement.originalImageSrc}
              onCropSave={async (cropped, dims, isActive) => {
                const committed = await commitImageElementCrop({
                  elementId: cropElement.id,
                  expectedImageSrc: cropElement.imageSrc!,
                  cropped,
                  dims,
                  session: cropTarget?.session,
                  isActive,
                  isMounted: () => isMountedRef.current,
                  onUpdate: updateElement,
                });
                if (committed) {
                  setCropTarget(null);
                }
                return committed;
              }}
            />
          </Suspense>
        )}
      </div>
    );
  }),
);
