import React, { useEffect, useLayoutEffect, useRef, useState, Suspense, lazy } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';

import { useAiEnhance } from '@/hooks/use-ai-enhance';
import { useBgRemoval } from '@/hooks/use-bg-removal';
import { useUiZoom } from '@/hooks/use-ui-zoom';
import { useEditorStore } from '@/lib/editor-store';

import { CanvasMenuSection } from './context-menu/canvas-menu-section';
import { ElementMenuSection } from './context-menu/element-menu-section';
import { SlotMenuSection } from './context-menu/slot-menu-section';

import type { PhysicalDimensionsMm } from '@/lib/canvas/crop-math';
import type { CanvasSlot, CanvasElement, ImageElement } from '@/lib/store/types';

const CropDialog = lazy(() =>
  import('../dialogs/crop-dialog').then((m) => ({ default: m.CropDialog })),
);

export interface ContextMenuPosition {
  x: number;
  y: number;
}

export interface ContextMenuTarget {
  id: string | null;
  type: 'element' | 'slot' | 'canvas';
}

export interface ContextMenuCropTarget {
  imageSrc: string;
  originalImageSrc?: string;
  targetAspect?: number;
  targetAspectLabel?: string;
  targetPhysicalMm?: PhysicalDimensionsMm;
  cancel?: () => void;
  onSave: (
    croppedB64: string,
    dims?: { width: number; height: number },
    isActive?: () => boolean,
  ) => void | boolean | Promise<void | boolean>;
}

interface ContextMenuProps {
  position: ContextMenuPosition;
  target: ContextMenuTarget;
  onClose: () => void;
}

export function ContextMenu({ position, target, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const focusIndexRef = React.useRef(-1);
  const previousFocusRef = React.useRef<HTMLElement | null>(null);
  const { zoomScale } = useUiZoom();
  const safeZoom = zoomScale > 0 ? zoomScale : 1;

  const { updateSlot, updateElement, pushHistory } = useEditorStore(
    useShallow((state) => ({
      updateSlot: state.updateSlot,
      updateElement: state.updateElement,
      pushHistory: state.pushHistory,
    })),
  );

  const onUpdateSlot = (id: string, patch: Partial<CanvasSlot>) => {
    updateSlot(id, patch);
  };

  const onUpdateElement = (id: string, patch: Partial<CanvasElement>) => {
    updateElement(id, patch);
  };

  // 🧭 معالجات الذكاء الاصطناعي حسب نوع الهدف (كانت مضمّنة هنا)
  const { isRemovingBg, handleRemoveBg } = useBgRemoval(
    target.type === 'slot' ? onUpdateSlot : onUpdateElement,
  );
  const { isEnhancing, handleEnhance } = useAiEnhance(
    target.type === 'slot' ? onUpdateSlot : onUpdateElement,
  );

  const [cropTarget, setCropTarget] = useState<ContextMenuCropTarget | null>(null);
  useLayoutEffect(() => () => cropTarget?.cancel?.(), [cropTarget]);

  // Close menu when clicking outside
  useEffect(() => {
    if (cropTarget) return;
    const handleClickOutside = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        onClose();
      }
    };

    document.addEventListener('mousedown', handleClickOutside, true);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside, true);
    };
  }, [cropTarget, onClose]);

  useEffect(() => {
    previousFocusRef.current = document.activeElement as HTMLElement | null;
    return () => {
      const previous = previousFocusRef.current;
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  // Handle keyboard navigation
  useEffect(() => {
    if (cropTarget) return;
    const MENUITEM_SELECTOR = "[role='menuitem']:not([disabled]):not([aria-disabled='true'])";
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      const menu = menuRef.current;
      if (!menu) return;
      const items = menu.querySelectorAll<HTMLElement>(MENUITEM_SELECTOR);
      if (items.length === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        const next = (focusIndexRef.current + 1 + items.length) % items.length;
        focusIndexRef.current = next;
        items[next]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = (focusIndexRef.current - 1 + items.length) % items.length;
        focusIndexRef.current = prev;
        items[prev]?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        focusIndexRef.current = 0;
        items[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        const last = items.length - 1;
        focusIndexRef.current = last;
        items[last]?.focus();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [cropTarget, onClose]);

  const handleAction = (action: () => void) => {
    action();
    onClose();
  };

  const handleActionWithHistory = (action: () => void) => {
    action();
    pushHistory();
    onClose();
  };

  const [menuSize, setMenuSize] = React.useState<{ w: number; h: number } | null>(null);

  useEffect(() => {
    if (menuRef.current) {
      setMenuSize({
        w: menuRef.current.offsetWidth,
        h: menuRef.current.offsetHeight,
      });
      const firstItem = menuRef.current.querySelector<HTMLElement>(
        "[role='menuitem']:not([disabled]):not([aria-disabled='true'])",
      );
      focusIndexRef.current = firstItem ? 0 : -1;
      requestAnimationFrame(() => firstItem?.focus({ preventScroll: true }));
    } else {
      focusIndexRef.current = -1;
    }
    // أعد القياس عندما يتغير محتوى القائمة أثناء فتحها (spinner ↔ نص) حتى لا تبقى المقاسات قديمة
  }, [target, position.x, position.y, isRemovingBg, isEnhancing]);

  const size = menuSize || { w: 190, h: 280 };

  const SAFETY_MARGIN = 12;
  const maxRight = window.innerWidth / safeZoom - SAFETY_MARGIN;
  const maxBottom = window.innerHeight / safeZoom - SAFETY_MARGIN;
  const minLeft = SAFETY_MARGIN;
  const minTop = SAFETY_MARGIN;
  const maxMenuHeight = Math.max(120, maxBottom - minTop);
  const clampedH = Math.min(size.h, maxMenuHeight);

  const scaledX = position.x / safeZoom;
  const scaledY = position.y / safeZoom;
  let left = scaledX;
  let top = scaledY;
  let originX = 'left';
  let originY = 'top';

  if (left + size.w > maxRight) {
    left = scaledX - size.w;
    originX = 'right';
  }
  if (top + clampedH > maxBottom) {
    top = scaledY - clampedH;
    originY = 'bottom';
  }

  left = Math.max(minLeft, Math.min(left, Math.max(minLeft, maxRight - size.w)));
  top = Math.max(minTop, Math.min(top, Math.max(minTop, maxBottom - clampedH)));

  const portal = createPortal(
    <div
      ref={menuRef}
      role="menu"
      tabIndex={-1}
      dir="rtl"
      aria-label="قائمة السياق"
      className="fixed z-(--z-menu) w-[200px] bg-popover backdrop-blur-2xl border border-border rounded-lg p-1 text-xs font-cairo overflow-y-auto select-none animate-in fade-in-80 zoom-in-95 duration-150 outline-none space-y-1 shadow-fluent-16 fluent-specular"
      style={{
        left: `${left}px`,
        top: `${top}px`,
        maxHeight: `${maxMenuHeight}px`,
        transformOrigin: `${originY} ${originX}`,
        visibility: menuSize === null ? 'hidden' : 'visible',
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {/* 🔹 الأقسام الثلاثة (كانت JSX ضخمة مضمّنة هنا) */}
      {target.type === 'element' && target.id && (
        <ElementMenuSection
          targetId={target.id}
          onClose={onClose}
          handleAction={handleAction}
          setCropTarget={setCropTarget}
          isRemovingBg={isRemovingBg}
          isEnhancing={isEnhancing}
          handleRemoveBg={handleRemoveBg as (el: ImageElement) => void}
          handleEnhance={handleEnhance as (el: ImageElement) => void}
        />
      )}

      {target.type === 'slot' && target.id && (
        <SlotMenuSection
          targetId={target.id}
          onClose={onClose}
          handleActionWithHistory={handleActionWithHistory}
          setCropTarget={setCropTarget}
          isRemovingBg={isRemovingBg}
          isEnhancing={isEnhancing}
          handleRemoveBg={handleRemoveBg as (slot: CanvasSlot) => void}
          handleEnhance={handleEnhance as (slot: CanvasSlot) => void}
          onUpdateSlot={onUpdateSlot}
        />
      )}

      {target.type === 'canvas' && <CanvasMenuSection handleAction={handleAction} />}
    </div>,
    document.body,
  );

  return (
    <>
      {!cropTarget && portal}
      {cropTarget && (
        <Suspense fallback={null}>
          <CropDialog
            open={!!cropTarget}
            onOpenChange={(op) => {
              if (!op) {
                cropTarget.cancel?.();
                setCropTarget(null);
                onClose();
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
    </>
  );
}
