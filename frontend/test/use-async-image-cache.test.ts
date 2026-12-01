import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

import {
  useAsyncImage,
  invalidateImageCache,
  preloadImageIntoCache,
} from '../src/hooks/use-async-image';
import * as displayImage from '../src/lib/canvas/display-image';
import { getCachedImage } from '../src/lib/canvas/image-cache';
import { advanceDocumentSession } from '../src/lib/io/document-session';

/**
 * انحدار كاش صور الواجهة (M-3 — تحصين useAsyncImage):
 *  - الطرد عند بلوغ الحد (100) يُسقط مرجع الكاش فقط ولا يُفرغ src
 *    الكائن الحي الذي قد تكون عقدة Konva تعرضه حالياً.
 *  - إصابة الكاش تُحدّث حداثة LRU (لا FIFO بتاريخ الإدراج الأول).
 *  - الإبطال (جزئي/كامل) يُفرغ الكاش فعلاً دون لمس الكائنات الحية.
 */

// ── محاكاة Image في jsdom: تحميل فوري + تسجيل كل src مُسند ──
// (عدد الإسنادات = عدد التحميلات الفعلية؛ الإصابة لا تُسند شيئاً)
const assignedSrcs: string[] = [];
// مصادر تُجبر على الفشل — لاختبار fallback مشتق العرض إلى الأصل
const failingSrcs = new Set<string>();

class MockImage {
  onload: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  complete = false;
  crossOrigin: string | null = null;
  private _src = '';
  decode() {
    return Promise.resolve();
  }
  set src(v: string) {
    this._src = v;
    assignedSrcs.push(v);
    if (failingSrcs.has(v)) {
      queueMicrotask(() => this.onerror?.({ target: this }));
      return;
    }
    queueMicrotask(() => {
      this.complete = true;
      this.onload?.({ target: this });
    });
  }
  get src() {
    return this._src;
  }
}

const RealImage = globalThis.Image;

beforeEach(() => {
  assignedSrcs.length = 0;
  failingSrcs.clear();
  globalThis.Image = MockImage as unknown as typeof Image;
  // حالة بداية حتمية: إفراغ الكاش الوحيد المشترك بين اختبارات الملف
  invalidateImageCache();
});

afterEach(() => {
  globalThis.Image = RealImage;
  invalidateImageCache();
});

let seq = 0;
const fresh = (label: string) => `https://cache-test.invalid/${label}-${seq++}.png`;

async function loadViaHook(src: string) {
  const { result, unmount } = renderHook(() => useAsyncImage(src));
  await waitFor(() => expect(result.current[1]).toBe('loaded'));
  const img = result.current[0];
  unmount();
  return img;
}

async function fillCache(n: number, tag: string) {
  for (let i = 0; i < n; i++) {
    await preloadImageIntoCache(fresh(`${tag}-${i}`));
  }
}

describe('useAsyncImage — كاش LRU', () => {
  it('الطرد عند الحد يُسقط المرجع دون تصفير src الصورة الحية', async () => {
    const victim = fresh('victim');
    const liveImg = await loadViaHook(victim);
    expect(liveImg?.src).toBe(victim);

    // تجاوز الحد (100) بكثير لطرد victim حتماً من أي حالة بداية
    await fillCache(150, 'filler');

    // الكائن الحي الذي تعرضه الكانفس لم يُمسّ
    expect(liveImg?.src).toBe(victim);

    // لكن مرجع الكاش سقط فعلاً: إعادة الطلب تُعيد التحميل من جديد
    const before = assignedSrcs.length;
    await loadViaHook(victim);
    expect(assignedSrcs.slice(before)).toEqual([victim]);
  });

  it('الإصابة تُحدّث حداثة LRU: الملموس حديثاً ينجو والمهمل يُطرد', async () => {
    const oldSrc = fresh('old');
    const hotSrc = fresh('hot');
    await loadViaHook(hotSrc);
    await loadViaHook(oldSrc);

    // لمس hot ليصبح الأحدث استخداماً
    await preloadImageIntoCache(hotSrc);

    // الكاش الآن [old, hot] + 99 مادة مالئة = 101 ⇒ طرد واحد لأقدم مفتاح
    await fillCache(99, 'fill');

    const before = assignedSrcs.length;
    await loadViaHook(hotSrc); // إصابة — بلا أي تحميل جديد
    expect(assignedSrcs.length).toBe(before);

    await loadViaHook(oldSrc); // miss — تحميل جديد واحد فقط
    expect(assignedSrcs.slice(before)).toEqual([oldSrc]);
  });

  it('invalidateImageCache (جزئي/كامل) يُفرغ الكاش دون لمس الكائن الحي', async () => {
    const src = fresh('live');
    const liveImg = await loadViaHook(src);

    invalidateImageCache(src);
    invalidateImageCache();
    expect(liveImg?.src).toBe(src);

    // الكاش فُرّغ فعلاً: إعادة الطلب تُعيد التحميل
    const before = assignedSrcs.length;
    await loadViaHook(src);
    expect(assignedSrcs.slice(before)).toEqual([src]);
  });
});

describe('useAsyncImage — مشتق العرض 2048px (ملكية الصور E5)', () => {
  it('المصدر المحلي يُحمَّل من مشتق Go 2048px ويُخزَّن بمفتاح الأصل', async () => {
    const src = '/local-image/photo-1.jpg';
    const img = await loadViaHook(src);

    // التحميل الفعلي استهلك المشتق لا الأصل كامل الدقة
    expect(assignedSrcs).toEqual(['/local-image/thumb/photo-1.jpg?w=2048']);
    // الكاش تحت مفتاح الأصل يحمل عنصر المشتق (عقد useAsyncImage بلا تغيير)
    expect(getCachedImage(`${src}__`)).toBe(img);
    expect(img?.src).toBe('/local-image/thumb/photo-1.jpg?w=2048');
  });

  it('فشل المشتق يعيد مسار الأصل القديم عبر fallback بنفس الوعد والمفتاح', async () => {
    const src = '/local-image/photo-2.jpg';
    failingSrcs.add('/local-image/thumb/photo-2.jpg?w=2048');
    const img = await loadViaHook(src);

    // محاولة المشتق أولاً ثم الأصل — بلا إعادة تسجيل مكررة بينهما
    expect(assignedSrcs).toEqual([
      '/local-image/thumb/photo-2.jpg?w=2048',
      '/local-image/photo-2.jpg',
    ]);
    expect(img?.src).toBe('/local-image/photo-2.jpg');
    // النتيجة النهائية مخزنة بمفتاح الأصل كالمعتاد
    expect(getCachedImage(`${src}__`)).toBe(img);
  });

  it('المصادر غير المحلية تتجاهل مشتق العرض كلياً', async () => {
    const src = 'data:image/png;base64,abc';
    const img = await loadViaHook(src);
    expect(assignedSrcs).toEqual([src]);
    expect(img?.src).toBe(src);
  });
});

describe('shared image load queue', () => {
  const pending: ControlledImage[] = [];
  let active = 0;
  let peak = 0;

  class ControlledImage extends MockImage {
    private url = '';
    finishDecode?: () => void;
    override decode() {
      return new Promise<void>((resolve) => {
        this.finishDecode = () => {
          active--;
          resolve();
        };
      });
    }
    override set src(url: string) {
      this.url = url;
      pending.push(this);
      peak = Math.max(peak, ++active);
    }
    override get src() {
      return this.url;
    }
    load() {
      this.complete = true;
      this.onload?.({ target: this });
    }
    fail() {
      active--;
      this.onerror?.({ target: this });
    }
    finish() {
      this.load();
      this.finishDecode?.();
    }
  }

  beforeEach(() => {
    pending.length = 0;
    active = 0;
    peak = 0;
    globalThis.Image = ControlledImage as unknown as typeof Image;
  });
  afterEach(() => vi.restoreAllMocks());

  it('coalesces hooks and preloads by source/CORS and holds the permit through decode', async () => {
    const source = fresh('shared');
    const a = preloadImageIntoCache(source, 'anonymous');
    const b = preloadImageIntoCache(source, 'use-credentials');
    const c = preloadImageIntoCache(fresh('other'));
    const d = preloadImageIntoCache(fresh('other'));
    const queued = fresh('queued');
    const preload = preloadImageIntoCache(queued);
    const first = renderHook(() => useAsyncImage(source, 'anonymous'));
    const waiting = renderHook(() => useAsyncImage(queued));

    expect(pending.map(({ src, crossOrigin }) => [src, crossOrigin])).toEqual([
      [source, 'anonymous'],
      [source, 'use-credentials'],
      [expect.any(String), null],
      [expect.any(String), null],
    ]);
    expect(peak).toBe(4);
    const [firstImage, ...otherImages] = pending;
    await act(async () => firstImage.load());
    expect(pending).toHaveLength(4);
    expect(first.result.current[1]).toBe('loading');
    await act(async () => {
      firstImage.finishDecode?.();
      await a;
    });
    expect(pending.map((image) => image.src).at(-1)).toBe(queued);
    expect(first.result.current[0]).toBe(firstImage);
    await act(async () => {
      for (const image of [...otherImages, pending[4]]) image.finish();
      await Promise.all([b, c, d, preload]);
    });
    expect(pending).toHaveLength(5);
    expect(waiting.result.current[0]).toBe(pending[4]);
    expect(peak).toBe(4);
  });

  it('keeps a derivative fallback in the same slot and forgets terminal failures', async () => {
    const source = '/local-image/retry.jpg';
    const view = renderHook(() => useAsyncImage(source));
    const preloaded = preloadImageIntoCache(source);
    const other = [1, 2, 3, 4].map(() => preloadImageIntoCache(fresh('queued')));
    expect(pending).toHaveLength(4);
    expect(pending[0].src).toBe('/local-image/thumb/retry.jpg?w=2048');
    await act(async () => pending[0].fail());
    expect(pending).toHaveLength(5);
    expect(pending[4].src).toBe(source);
    expect(peak).toBe(4);
    await act(async () => {
      pending[4].fail();
      await preloaded;
    });
    expect(view.result.current).toEqual([undefined, 'failed']);
    expect(getCachedImage(`${source}__`)).toBeUndefined();
    expect(pending).toHaveLength(6);
    for (const i of [1, 2, 3, 5]) pending[i].finish();
    await Promise.all(other);
    const retry = preloadImageIntoCache(source);
    expect(pending[6].src).toBe('/local-image/thumb/retry.jpg?w=2048');
    pending[6].finish();
    await retry;
    expect(getCachedImage(`${source}__`)).toBe(pending[6]);
  });

  it('does not warm a display proxy for a load started in a previous document', async () => {
    const warm = vi.spyOn(displayImage, 'ensureDisplayProxy').mockResolvedValue();
    const old = preloadImageIntoCache(fresh('old-document'));
    advanceDocumentSession();
    const next = preloadImageIntoCache(fresh('current-document'));
    pending[0].finish();
    pending[1].finish();
    await Promise.all([old, next]);
    expect(warm).toHaveBeenCalledExactlyOnceWith(pending[1]);
  });

  it('does not repopulate an invalidated entry with the old job', async () => {
    const source = fresh('invalidated');
    const old = preloadImageIntoCache(source);
    invalidateImageCache(source);
    const next = preloadImageIntoCache(source);
    expect(pending).toHaveLength(2);
    pending[1].finish();
    await next;
    pending[0].finish();
    await old;
    expect(getCachedImage(`${source}__`)).toBe(pending[1]);
    expect(pending[0].src).toBe(source);
  });
});
