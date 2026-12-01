import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import {
  resolveImageAspectRatio,
  resolveBatchImageAspectRatios,
  resolveBatchImageDimensions,
  getCachedImageAspectRatio,
  getCachedImageDimensions,
  setCachedImageAspectRatio,
  setCachedImageDimensions,
  clearImageAspectRatioCache,
} from '../src/lib/canvas/image-dimensions';
import { measureImageAspect } from '../src/lib/canvas/measure-image';
import * as AppWails from '../wailsjs/go/main/App';

vi.mock('../wailsjs/go/main/App', () => ({
  GetImageDimensions: vi.fn(),
  GetBatchImageDimensions: vi.fn(),
}));

describe('image-dimensions & measure-image acceleration tests', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    clearImageAspectRatioCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('resolves aspect ratio via GetImageDimensions and caches result in memory', async () => {
    vi.mocked(AppWails.GetImageDimensions).mockResolvedValueOnce({
      width: 1200,
      height: 800,
      orientation: 1,
      isRotated: false,
    });

    const src = '/local-image/img_123.jpg';
    const aspect1 = await resolveImageAspectRatio(src);
    expect(aspect1).toBe(1.5);
    expect(AppWails.GetImageDimensions).toHaveBeenCalledTimes(1);

    // Second call must be served from in-memory cache without calling Go again
    const aspect2 = await resolveImageAspectRatio(src);
    expect(aspect2).toBe(1.5);
    expect(AppWails.GetImageDimensions).toHaveBeenCalledTimes(1);
    expect(getCachedImageAspectRatio(src)).toBe(1.5);
  });

  it('correctly swaps width and height when isRotated is true', async () => {
    vi.mocked(AppWails.GetImageDimensions).mockResolvedValueOnce({
      width: 1200,
      height: 800,
      orientation: 6,
      isRotated: true,
    });

    const src = '/local-image/img_rotated.jpg';
    const aspect = await resolveImageAspectRatio(src);
    expect(aspect).toBeCloseTo(800 / 1200, 5);
    expect(getCachedImageAspectRatio(src)).toBeCloseTo(800 / 1200, 5);
  });

  it('resolves batch aspect ratios in a single GetBatchImageDimensions IPC call', async () => {
    const srcs = ['/local-image/a.jpg', '/local-image/b.jpg', '/local-image/c.jpg'];

    vi.mocked(AppWails.GetBatchImageDimensions).mockResolvedValueOnce({
      '/local-image/a.jpg': { width: 1000, height: 500, orientation: 1, isRotated: false },
      '/local-image/b.jpg': { width: 600, height: 600, orientation: 1, isRotated: false },
      '/local-image/c.jpg': { width: 800, height: 1200, orientation: 6, isRotated: true },
    });

    const resultMap = await resolveBatchImageAspectRatios(srcs);

    expect(AppWails.GetBatchImageDimensions).toHaveBeenCalledTimes(1);
    expect(AppWails.GetBatchImageDimensions).toHaveBeenCalledWith(srcs);

    expect(resultMap.get('/local-image/a.jpg')).toBe(2.0);
    expect(resultMap.get('/local-image/b.jpg')).toBe(1.0);
    expect(resultMap.get('/local-image/c.jpg')).toBe(1.5);

    // All should now be present in the cache
    expect(getCachedImageAspectRatio('/local-image/a.jpg')).toBe(2.0);
    expect(getCachedImageAspectRatio('/local-image/b.jpg')).toBe(1.0);
    expect(getCachedImageAspectRatio('/local-image/c.jpg')).toBe(1.5);

    // Subsequent batch call with the same srcs should NOT invoke Go
    const secondResult = await resolveBatchImageAspectRatios(srcs);
    expect(AppWails.GetBatchImageDimensions).toHaveBeenCalledTimes(1);
    expect(secondResult.get('/local-image/a.jpg')).toBe(2.0);

    expect(await resolveBatchImageDimensions(['/local-image/c.jpg'])).toEqual(
      new Map([['/local-image/c.jpg', { width: 1200, height: 800 }]]),
    );
    expect(AppWails.GetBatchImageDimensions).toHaveBeenCalledTimes(1);
    expect(AppWails.GetImageDimensions).not.toHaveBeenCalled();
  });

  it('keeps cached and partial batch results ahead of concurrent fallbacks in completion order', async () => {
    const slow = '/local-image/partial-slow.jpg';
    const fast = '/local-image/partial-fast.jpg';
    const batched = '/local-image/partial-rotated.jpg';
    const cached = '/local-image/partial-cached.jpg';
    setCachedImageDimensions(cached, 700, 350);

    vi.mocked(AppWails.GetBatchImageDimensions).mockResolvedValueOnce({
      [batched]: { width: 1600, height: 900, orientation: 6, isRotated: true },
      [fast]: { width: 0, height: 900, orientation: 1, isRotated: false },
    });
    const pending =
      Promise.withResolvers<Awaited<ReturnType<typeof AppWails.GetImageDimensions>>>();
    vi.mocked(AppWails.GetImageDimensions)
      .mockReturnValueOnce(pending.promise as ReturnType<typeof AppWails.GetImageDimensions>)
      .mockResolvedValueOnce({ width: 800, height: 400, orientation: 1, isRotated: false });

    const result = resolveBatchImageDimensions([slow, batched, '', fast, cached, batched]);
    await vi.waitFor(() => expect(AppWails.GetImageDimensions).toHaveBeenCalledTimes(2));
    expect(AppWails.GetImageDimensions).toHaveBeenNthCalledWith(1, slow);
    expect(AppWails.GetImageDimensions).toHaveBeenNthCalledWith(2, fast);
    pending.resolve({ width: 900, height: 600, orientation: 1, isRotated: false });

    const dimensions = await result;
    expect([...dimensions]).toEqual([
      [cached, { width: 700, height: 350 }],
      [batched, { width: 900, height: 1600 }],
      [fast, { width: 800, height: 400 }],
      [slow, { width: 900, height: 600 }],
    ]);
    expect(AppWails.GetBatchImageDimensions).toHaveBeenCalledExactlyOnceWith([
      slow,
      batched,
      fast,
      batched,
    ]);
    expect(getCachedImageAspectRatio(batched)).toBe(900 / 1600);
    expect(getCachedImageDimensions(batched)).toEqual(dimensions.get(batched));
    expect(getCachedImageDimensions(batched)).not.toBe(dimensions.get(batched));
  });

  it.each([
    ['resolveBatchImageDimensions', resolveBatchImageDimensions, false],
    ['resolveBatchImageAspectRatios', resolveBatchImageAspectRatios, true],
  ] as const)(
    '%s keeps its own warning and fallback after a rejected batch',
    async (context, resolveBatch, usesDefaultRatio) => {
      const src = `/local-image/${context}-failed.jpg`;
      const batchError = new Error('batch IPC failed');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      vi.mocked(AppWails.GetBatchImageDimensions).mockRejectedValueOnce(batchError);
      vi.mocked(AppWails.GetImageDimensions).mockResolvedValueOnce({
        width: 0,
        height: 0,
        orientation: 1,
        isRotated: false,
      });
      vi.stubGlobal(
        'Image',
        class {
          onerror: (() => void) | null = null;
          set src(value: string) {
            if (value) queueMicrotask(() => this.onerror?.());
          }
        },
      );

      const result = await resolveBatch([src]);

      expect([...result]).toEqual(usesDefaultRatio ? [[src, 1]] : []);
      expect(AppWails.GetBatchImageDimensions).toHaveBeenCalledExactlyOnceWith([src]);
      expect(AppWails.GetImageDimensions).toHaveBeenCalledExactlyOnceWith(src);
      expect(warn).toHaveBeenCalledExactlyOnceWith(
        '[image-dimensions]',
        `[${context}] Go batch call failed, will fallback:`,
        batchError,
      );
      expect(getCachedImageDimensions(src)).toBeUndefined();
      expect(getCachedImageAspectRatio(src)).toBeUndefined();
    },
  );

  it('uses an aspect-only cache entry for ratios, but still looks up full dimensions', async () => {
    const src = '/local-image/aspect-only.jpg';
    setCachedImageAspectRatio(src, 4);
    vi.mocked(AppWails.GetBatchImageDimensions).mockResolvedValueOnce({
      [src]: { width: 1200, height: 800, orientation: 6, isRotated: true },
    });

    expect((await resolveBatchImageAspectRatios([src])).get(src)).toBe(4);
    expect(getCachedImageDimensions(src)).toBeUndefined();
    expect(AppWails.GetBatchImageDimensions).not.toHaveBeenCalled();

    expect((await resolveBatchImageDimensions([src])).get(src)).toEqual({
      width: 800,
      height: 1200,
    });
    expect(AppWails.GetBatchImageDimensions).toHaveBeenCalledExactlyOnceWith([src]);
    expect(AppWails.GetImageDimensions).not.toHaveBeenCalled();
    expect(getCachedImageAspectRatio(src)).toBe(800 / 1200);
  });

  it('measureImageAspect immediately returns cached aspect ratio without DOM Image instantiation', async () => {
    setCachedImageAspectRatio('/local-image/cached.jpg', 1.75);

    const aspect = await measureImageAspect('/local-image/cached.jpg');
    expect(aspect).toBe(1.75);
    expect(AppWails.GetImageDimensions).not.toHaveBeenCalled();
  });
});
