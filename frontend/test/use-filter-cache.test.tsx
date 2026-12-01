import { act, renderHook } from '@testing-library/react';
import Konva from 'konva';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useFilterCache, type CacheableKonvaNode } from '../src/hooks/use-filter-cache';
import {
  useCanvasInteraction,
  resetCanvasInteraction,
} from '../src/lib/canvas/canvas-interaction-store';
import { useRenderQuality } from '../src/lib/canvas/render-quality';
import { useEditorStore } from '../src/lib/editor-store';

const capture = vi.hoisted(() => ({ active: false }));
vi.mock('@/lib/canvas/konva-export-utils', () => ({ isStageCaptureActive: () => capture.active }));
beforeEach(() => {
  vi.useFakeTimers();
  capture.active = false;
  useEditorStore.getState().reset();
  resetCanvasInteraction();
});
afterEach(() => vi.useRealTimers());

function setup(observeCropChanges = false) {
  const stage = { width: () => 1000, scaleX: () => 1 };
  const node: CacheableKonvaNode = {
    getStage: () => stage,
    width: () => 100,
    height: () => 100,
    clearCache: vi.fn(),
    cache: vi.fn(),
    isCached: () => true,
    on: vi.fn(),
    off: vi.fn(),
  };
  const nodeRef = { current: node };
  const view = renderHook(() =>
    useFilterCache({
      nodeRef,
      hasFilters: true,
      canvasWidth: 1000,
      image: null,
      observeCropChanges,
    }),
  );
  vi.mocked(node.cache!).mockClear();
  vi.mocked(node.clearCache!).mockClear();
  return { ...view, node, stage };
}

describe('useFilterCache all-image capture and gesture barrier', () => {
  it.each(['capture', 'drag', 'transform'] as const)(
    'defers cache mutation during %s and retries once settled',
    (reason) => {
      const view = setup();
      act(() => {
        if (reason === 'capture') capture.active = true;
        else if (reason === 'drag') useCanvasInteraction.getState().setIsDragging(true);
        else useCanvasInteraction.getState().setIsTransforming(true);
        view.result.current(true);
        vi.advanceTimersByTime(240);
      });
      expect(view.node.cache).not.toHaveBeenCalled();
      expect(view.node.clearCache).not.toHaveBeenCalled();
      act(() => {
        capture.active = false;
        resetCanvasInteraction();
        vi.advanceTimersByTime(120);
      });
      expect(view.node.cache).toHaveBeenCalledTimes(1);
      view.unmount();
    },
  );

  it.each(['capture', 'drag', 'transform'] as const)(
    'preserves pending crop settlement when the %s retry resumes',
    (reason) => {
      const view = setup(true);
      const invalidateCrop = vi.mocked(view.node.on!).mock.calls[0][1];
      act(() => invalidateCrop());
      vi.mocked(view.node.clearCache!).mockClear();
      act(() => {
        if (reason === 'capture') capture.active = true;
        else if (reason === 'drag') useCanvasInteraction.getState().setIsDragging(true);
        else useCanvasInteraction.getState().setIsTransforming(true);
        view.result.current(true);
        vi.advanceTimersByTime(500);
      });
      expect(view.node.cache).not.toHaveBeenCalled();
      expect(view.node.clearCache).not.toHaveBeenCalled();
      act(() => {
        capture.active = false;
        resetCanvasInteraction();
        vi.advanceTimersByTime(499);
      });
      expect(view.node.cache).not.toHaveBeenCalled();
      expect(view.node.clearCache).not.toHaveBeenCalled();
      act(() => vi.advanceTimersByTime(1));
      expect(view.node.cache).toHaveBeenCalledTimes(1);
      expect(view.node.clearCache).toHaveBeenCalledTimes(1);
      act(() => vi.advanceTimersByTime(1000));
      expect(view.node.cache).toHaveBeenCalledTimes(1);
      view.unmount();
    },
  );

  it('debounces fit-mode changes and cancels deferred work on unmount', () => {
    const view = setup();
    view.stage.scaleX = () => 2;
    act(() => {
      useEditorStore.getState().setCanvasFitMode('width');
      vi.advanceTimersByTime(119);
    });
    expect(view.node.cache).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(view.node.cache).toHaveBeenCalledTimes(1);
    capture.active = true;
    act(() => view.result.current(true));
    view.unmount();
    capture.active = false;
    vi.advanceTimersByTime(500);
  });
});

describe('useFilterCache scene allocations', () => {
  it('uses Konva setter invalidation for pixel values and filter lists without rebaking', () => {
    const image = document.createElement('canvas');
    const node = new Konva.Group({ width: 100, height: 100 });
    const cache = vi.spyOn(node, 'cache').mockReturnValue(node);
    const clearCache = vi.spyOn(node, 'clearCache').mockReturnValue(node);
    const nodeRef = { current: node };
    const { rerender } = renderHook(
      ({ brightness, filters }) => {
        useLayoutEffect(() => {
          node.setAttrs({ brightness });
        }, [brightness]);
        useLayoutEffect(() => {
          node.setAttrs({ filters });
        }, [filters]);
        useFilterCache({ nodeRef, hasFilters: true, canvasWidth: 1000, image });
      },
      { initialProps: { brightness: 0.1, filters: [Konva.Filters.Brighten] } },
    );
    expect(cache).toHaveBeenCalledTimes(1);
    expect(clearCache).toHaveBeenCalledTimes(1);

    const filters = node.filters()!;
    for (const brightness of [0.2, 0.3, 0.4]) {
      node._filterUpToDate = true;
      rerender({ brightness, filters });
      expect(node._filterUpToDate).toBe(false);
    }
    node._filterUpToDate = true;
    rerender({ brightness: 0.4, filters: [Konva.Filters.Contrast] });
    expect(node._filterUpToDate).toBe(false);
    expect(cache).toHaveBeenCalledTimes(1);
    expect(clearCache).toHaveBeenCalledTimes(1);
  });

  it('rebuilds source, radius, observed geometry, and drag quality, then clears on disable', () => {
    const image = document.createElement('img');
    let width = 100;
    let cached = false;
    const cache = vi.fn(() => {
      cached = true;
    });
    const clearCache = vi.fn(() => {
      cached = false;
    });
    const on = vi.fn<NonNullable<CacheableKonvaNode['on']>>();
    const nodeRef = {
      current: {
        width: () => width,
        height: () => 100,
        isCached: () => cached,
        on,
        cache,
        clearCache,
      },
    };
    const { rerender } = renderHook(
      ({ image, cornerRadius, hasFilters }) =>
        useFilterCache({
          nodeRef,
          image,
          hasFilters,
          canvasWidth: 1000,
          sceneKey: cornerRadius,
          observeCropChanges: true,
        }),
      { initialProps: { image, cornerRadius: 0, hasFilters: true } },
    );
    const source = document.createElement('img');
    rerender({ image: source, cornerRadius: 0, hasFilters: true });
    rerender({ image: source, cornerRadius: 5, hasFilters: true });
    expect(cache).toHaveBeenCalledTimes(3);

    act(() => {
      width = 150;
      on.mock.calls[0][1]();
    });
    act(() => useRenderQuality.getState().setIsDraggingFilter(true));
    expect(cache).toHaveBeenCalledTimes(3);
    act(() => vi.advanceTimersByTime(500));
    expect(cache).toHaveBeenCalledTimes(4);
    expect(cache).toHaveBeenLastCalledWith(
      expect.objectContaining({ width: 150, pixelRatio: 0.3 }),
    );
    act(() => useRenderQuality.getState().setIsDraggingFilter(false));
    expect(cache).toHaveBeenCalledTimes(5);
    expect(cache).toHaveBeenLastCalledWith(expect.objectContaining({ pixelRatio: 1.2 }));

    capture.active = true;
    rerender({ image: source, cornerRadius: 5, hasFilters: false });
    expect(cached).toBe(true);
    capture.active = false;
    act(() => vi.advanceTimersByTime(120));
    expect(cached).toBe(false);
    expect(cache).toHaveBeenCalledTimes(5);
  });

  it('keeps a forced scene rebuild after a zoom arrives during capture', () => {
    const node = { isCached: () => true, cache: vi.fn(), clearCache: vi.fn() };
    const nodeRef = { current: node };
    const { rerender } = renderHook(
      (sceneKey) =>
        useFilterCache({ nodeRef, hasFilters: true, image: null, canvasWidth: 1, sceneKey }),
      { initialProps: 0 },
    );
    capture.active = true;
    rerender(10);
    act(() => {
      useEditorStore.getState().setCanvasFitMode('width');
      vi.advanceTimersByTime(240);
    });
    expect(node.cache).toHaveBeenCalledTimes(1);
    capture.active = false;
    act(() => vi.advanceTimersByTime(120));
    expect(node.cache).toHaveBeenCalledTimes(2);
  });
});
