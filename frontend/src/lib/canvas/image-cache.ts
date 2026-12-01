/**
 * Image Cache & Preloader (Canvas & UI Image Pipeline)
 *
 * كاش صور نقي في طبقة المكتبات (lib/canvas) بمعمارية LRU بسقفين: 100 صورة
 * و256 MiB تقديرية — أيّهما بلغ أولاً يُطلق أقدم إدخال.
 * مستقل تماماً عن React hooks ولا يعتمد على دورة حياة المكونات،
 * مما يسمح لشرائح Zustand (مثل core-slice) باستدعائه مباشرةً
 * دون اختراق حدود الطبقات بين الستور والواجهة.
 */

import { ensureDisplayProxy, registerDisplayOwnership } from './display-image';
import { buildDisplaySrcFor } from './thumbnail-src';
import { getDocumentSession } from '../io/document-session';

const imageCache = new Map<string, HTMLImageElement>();
const pendingLoads = new Map<string, Promise<HTMLImageElement>>();
const loadQueue: Array<() => void> = [];
// Limit decoded working sets during a burst of image nodes and preloads.
const MAX_IN_FLIGHT_LOADS = 4;
let activeLoads = 0;

const MAX_IMAGE_CACHE = 100;
// سقف بايتات تقديري بجانب سقف العدد: 100 صورة بدقة كاملة قد تعني ~9.6 غ.ب
// لصور 24 ميجابكسل (24MP × 4 بايت × 100)، وهو ما يُغرق الذاكرة بلا حاجة.
const MAX_CACHE_BYTES = 256 * 1024 * 1024;

const cacheBytes = new Map<string, number>();
let totalCacheBytes = 0;

function estimateBytes(img: HTMLImageElement): number {
  const w = img.naturalWidth || img.width || 0;
  const h = img.naturalHeight || img.height || 0;
  // الصور بلا أبعاد معروفة (jsdom/قبل الـ decode) لا تُحتسب في ميزانية البايتات.
  return w > 0 && h > 0 ? w * h * 4 : 0;
}

function dropKey(key: string): void {
  if (!imageCache.delete(key)) return;
  totalCacheBytes -= cacheBytes.get(key) ?? 0;
  cacheBytes.delete(key);
}

// إسقاط أقدم إدخال حتى يتحقق سقف العدد والبايتات معاً، مع إبقاء الإدخال
// الجديد وحده إن كان أكبر من الميزانية كاملة (وإلا طُرد فوراً).
// ⚠️ حذف الإدخال فقط دون لمس img.src: الكائن المطرود قد تكون عقدة Konva
// تعرضه حالياً (نفس المرجع مُمرَّر عبر setImage)، وتصفير src كان سيُفرغ
// الصورة من الكانفس. جامع القمامة يحرر الذاكرة عند زوال آخر مرجع حي.
function evictOverflow(): void {
  while (
    imageCache.size > 1 &&
    (imageCache.size > MAX_IMAGE_CACHE || totalCacheBytes > MAX_CACHE_BYTES)
  ) {
    const oldestKey = imageCache.keys().next().value;
    if (!oldestKey) break;
    dropKey(oldestKey);
  }
}

export function touchCacheKey(key: string): void {
  // إعادة الإدراج عند الإصابة لتحريك المفتاح إلى نهاية ترتيب Map (الأحدث استخداماً) —
  // بلا هذا، يبقى ترتيب الطرد بتاريخ الإدراج الأول (FIFO) لا بالاستخدام الفعلي (LRU).
  const img = imageCache.get(key);
  if (img) {
    imageCache.delete(key);
    imageCache.set(key, img);
  }
}

export function setWithLRU(key: string, img: HTMLImageElement): void {
  // If already present, re-insert to mark as recently used
  if (imageCache.has(key)) {
    dropKey(key);
  }
  imageCache.set(key, img);
  const bytes = estimateBytes(img);
  cacheBytes.set(key, bytes);
  totalCacheBytes += bytes;
  evictOverflow();
}

export function getCachedImage(key: string): HTMLImageElement | undefined {
  return imageCache.get(key);
}

const CORS_MODES = ['', 'anonymous', 'use-credentials'] as const;

function corsMode(crossOrigin?: string): (typeof CORS_MODES)[number] {
  if (!crossOrigin) return '';
  // HTML CORS keywords are case insensitive; other nonempty values are anonymous.
  return crossOrigin.toLowerCase() === 'use-credentials' ? 'use-credentials' : 'anonymous';
}

function imageCacheKey(src: string, mode: (typeof CORS_MODES)[number]): string {
  return `${src}__${mode}`;
}

export function getCachedImageForSource(
  src: string,
  crossOrigin?: string,
): HTMLImageElement | undefined {
  return getCachedImage(imageCacheKey(src, corsMode(crossOrigin)));
}

export function invalidateImageCache(src?: string): void {
  if (src) {
    dropKey(src);
    for (const mode of CORS_MODES) {
      const key = imageCacheKey(src, mode);
      dropKey(key);
      pendingLoads.delete(key);
    }
  } else {
    imageCache.clear();
    cacheBytes.clear();
    totalCacheBytes = 0;
    pendingLoads.clear();
  }
}

function loadAndDecode(src: string, crossOrigin?: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    if (crossOrigin) img.crossOrigin = crossOrigin;
    const detach = () => {
      img.onload = null;
      img.onerror = null;
    };
    img.onload = async () => {
      detach();
      try {
        await img.decode?.();
      } catch {
        // A loaded element remains usable where explicit decode is unsupported or fails.
      }
      resolve(img);
    };
    img.onerror = () => {
      detach();
      reject(new Error(`Failed to load image: ${src}`));
    };
    img.src = src;
  });
}

function drainLoadQueue(): void {
  while (activeLoads < MAX_IN_FLIGHT_LOADS && loadQueue.length > 0) {
    activeLoads++;
    loadQueue.shift()!();
  }
}

/** The display loader and preloader share the same queued job, including original fallback. */
export function loadImageIntoCache(src: string, crossOrigin?: string): Promise<HTMLImageElement> {
  const mode = corsMode(crossOrigin);
  const key = imageCacheKey(src, mode);
  const cached = getCachedImage(key);
  if (cached) {
    touchCacheKey(key);
    return Promise.resolve(cached);
  }
  const pending = pendingLoads.get(key);
  if (pending) return pending;

  const documentSession = getDocumentSession();
  const run = async () => {
    const displaySrc = buildDisplaySrcFor(src);
    let image: HTMLImageElement;
    let derivative = displaySrc !== src;
    try {
      image = await loadAndDecode(displaySrc, mode);
    } catch (error) {
      if (!derivative) throw error;
      derivative = false;
      image = await loadAndDecode(src, mode);
    }
    if (derivative) registerDisplayOwnership(image, src);
    // Invalidating the cache must not let an older job replace a newer entry.
    // The image itself can still be returned to consumers already awaiting it.
    if (pendingLoads.get(key) === promise) {
      setWithLRU(key, image);
      if (getDocumentSession() === documentSession) {
        void ensureDisplayProxy(image).catch(() => {});
      }
    }
    return image;
  };

  const promise = new Promise<HTMLImageElement>((resolve, reject) => {
    loadQueue.push(() => {
      void run()
        .finally(() => {
          if (pendingLoads.get(key) === promise) pendingLoads.delete(key);
          activeLoads--;
          drainLoadQueue();
        })
        .then(resolve, reject);
    });
  });
  pendingLoads.set(key, promise);
  drainLoadQueue();
  return promise;
}

/** Best-effort preload; callers can continue when neither the derivative nor original loads. */
export function preloadImageIntoCache(src: string, crossOrigin?: string): Promise<void> {
  if (!src) return Promise.resolve();
  return loadImageIntoCache(src, crossOrigin).then(
    () => undefined,
    () => undefined,
  );
}
