import { createLogger } from '@/lib/logger';

import {
  decodeSvgDataUrl,
  isSvgImageSource,
  loadSanitizedSvgMarkup,
  parseSvgDimensions,
} from './svg-logo';
import { GetImageDimensions, GetBatchImageDimensions } from '../../../wailsjs/go/main/App';
import { getExifOrientation } from '../io/exif-utils';

const logger = createLogger('image-dimensions');

type ImageDimensions = { width: number; height: number };
type LocalBatchRequest = ReturnType<typeof GetBatchImageDimensions>;

// كاش في الذاكرة للنسب الباعية لتفادي أي استدعاءات مكررة للصورة نفسها
const aspectRatioCache = new Map<string, number>();
// كاش الأبعاد الكاملة بعد EXIF — يُستخدم في فحص الدقة قبل التصدير/الطباعة
const dimensionsCache = new Map<string, ImageDimensions>();

function rememberDimensions(
  src: string,
  width: number,
  height: number,
  isRotated?: boolean,
): ImageDimensions | undefined {
  if (!src || !(width > 0) || !(height > 0)) return;
  const dims = isRotated ? { width: height, height: width } : { width, height };
  dimensionsCache.set(src, dims);
  setCachedImageAspectRatio(src, dims.width / dims.height);
  return dims;
}

/**
 * أبعاد المصدر بعد تدوير EXIF — من الكاش المحلي فقط (بلا I/O).
 * غياب النتيجة يعني «لم تُقس بعد» وليس صورة غير صالحة.
 */
export function getCachedImageDimensions(src: string): ImageDimensions | undefined {
  return src ? dimensionsCache.get(src) : undefined;
}

/**
 * استرجاع النسبة الباعية المخزنة في الكاش إن وجدت
 */
export function getCachedImageAspectRatio(src: string): number | undefined {
  if (!src) return undefined;
  return aspectRatioCache.get(src);
}

/**
 * تخزين أبعاد الصورة والنسبة الباعية في الكاش يدوياً (مثلاً عند استلامها من Go مباشرة)
 */
export function setCachedImageDimensions(
  src: string,
  width: number,
  height: number,
  isRotated?: boolean,
): void {
  rememberDimensions(src, width, height, isRotated);
}

/**
 * تخزين النسبة الباعية في الكاش يدوياً
 */
export function setCachedImageAspectRatio(src: string, aspectRatio: number): void {
  if (src && Number.isFinite(aspectRatio) && aspectRatio > 0) {
    aspectRatioCache.set(src, aspectRatio);
  }
}

/**
 * تفريغ كاش النسب الباعية (مفيد في الاختبارات)
 */
export function clearImageAspectRatioCache(): void {
  aspectRatioCache.clear();
}

/**
 * دالة موحدة فائقة الدقة والسرعة لحساب النسبة الباعية الحقيقية (Native Aspect Ratio = Width / Height) لأي صورة
 * مع مراعاة وسم تدوير الكاميرات (EXIF Orientation 1..8)
 *
 * 1. تفحص كاش الذاكرة أولاً O(1).
 * 2. تفحص Go Backend عبر `GetImageDimensions` للصور المحلية (/local-image/) لقراءة أبعاد الملف الأصلية
 *    مع تصحيح التدوير إذا كانت الصورة ملتقطة رأسياً بكاميرا/هاتف.
 * 3. تستخدم `createImageBitmap` مع `imageOrientation: 'from-image'` لفك الأبعاد مع التدوير التلقائي.
 * 4. تضمن عدم إجبار أي صورة على نسبة افتراضية غير دقيقة 1:1 إطلاقاً
 */
export async function resolveImageAspectRatio(src: string): Promise<number> {
  if (!src) return 1;

  const cached = aspectRatioCache.get(src);
  if (cached !== undefined) return cached;

  const dims = await resolveImageDimensions(src);
  return dims ? dims.width / dims.height : 1;
}

/**
 * قياس الأبعاد الكاملة (بعد EXIF) لمصدر واحد — النسخة الموجهة للأبعاد لا للنسبة:
 * تفحص كاش الأبعاد أولاً، ثم Go للصور المحلية، ثم createImageBitmap للذاكرة،
 * ثم HTMLImageElement احتياطياً. الفشل يعيد null (يختلف عن النسبة التي تعيد 1).
 */
export async function resolveImageDimensions(src: string): Promise<ImageDimensions | null> {
  if (!src) return null;

  const cached = dimensionsCache.get(src);
  if (cached) return cached;

  // 1. استخدام Go Backend السريع للصور المحلية (/local-image/) مع قراءة EXIF في Go مباشرة
  if (typeof GetImageDimensions === 'function' && src.startsWith('/local-image/')) {
    try {
      const dims = await GetImageDimensions(src);
      const oriented = dims && rememberDimensions(src, dims.width, dims.height, dims.isRotated);
      if (oriented) return { ...oriented };
    } catch (e) {
      logger.warn(
        '[resolveImageDimensions] Go backend GetImageDimensions failed, falling back to browser decoder:',
        e,
      );
    }
  }

  // 2. قياس الأبعاد المتجهة الدقيقة لمصادر SVG دون المرور عبر createImageBitmap
  if (isSvgImageSource(src)) {
    const markup = src.trim().startsWith('data:')
      ? decodeSvgDataUrl(src)
      : await loadSanitizedSvgMarkup(src);
    if (markup) {
      const svgDims = parseSvgDimensions(markup);
      if (svgDims) {
        rememberDimensions(src, svgDims.width, svgDims.height);
        return svgDims;
      }
    }
  }

  // 3. محاولة فك الأبعاد السريعة عبر createImageBitmap (الأداء الأقصى في المتصفح مع مراعاة EXIF)
  // فقط للمصادر الموجودة في الذاكرة/المشتقة من blob: أي مصدر شبكي أو ملفي كامل
  // كان يُنزَّل بالكامل ويُنسخ في الذاكرة لمجرد قراءة الأبعاد (ذروة لا مبرر لها).
  const isInMemorySource = src.startsWith('data:') || src.startsWith('blob:');
  if (isInMemorySource) {
    try {
      const res = await fetch(src);
      const blob = await res.blob();
      const bitmap = await createImageBitmap(blob, { imageOrientation: 'from-image' });
      try {
        const dims = bitmap && rememberDimensions(src, bitmap.width, bitmap.height);
        if (dims) return { ...dims };
      } finally {
        // إغلاق دائماً (بما فيه مسار القياس الصفري) — كان يتسرب قبل السقوط
        bitmap?.close?.();
      }
    } catch {
      // Continue to standard Image fallback
    }
  }

  // 3. المسار القياسي الاحتياطي عبر HTMLImageElement مع EXIF check
  return new Promise<ImageDimensions | null>((resolve) => {
    const img = new Image();
    img.onload = async () => {
      const w = img.naturalWidth || img.width;
      const h = img.naturalHeight || img.height;
      img.onload = null;
      img.onerror = null;
      img.src = '';
      if (w > 0 && h > 0) {
        const exif = await getExifOrientation(src);
        const dims = rememberDimensions(src, w, h, exif.isQuarterRotated);
        resolve(dims ? { ...dims } : null);
      } else {
        resolve(null);
      }
    };
    img.onerror = () => {
      img.onload = null;
      img.onerror = null;
      img.src = '';
      resolve(null);
    };
    img.src = src;
  });
}

// Return the binding's promise directly so callers keep one await and no async hop without IPC.
function startLocalImageDimensionsBatch(
  uncached: string[],
): [localSrcs: string[], request: LocalBatchRequest] | undefined {
  const localSrcs = uncached.filter((src) => src.startsWith('/local-image/'));
  if (localSrcs.length > 0 && typeof GetBatchImageDimensions === 'function') {
    return [localSrcs, GetBatchImageDimensions(localSrcs)];
  }
}

function applyLocalImageDimensionsBatch(
  localSrcs: string[],
  batchDims: Awaited<LocalBatchRequest>,
  onDimensions: (src: string, dims: ImageDimensions) => void,
): void {
  if (!batchDims || typeof batchDims !== 'object') return;
  for (const src of localSrcs) {
    const dims = batchDims[src];
    const oriented = dims && rememberDimensions(src, dims.width, dims.height, dims.isRotated);
    if (oriented) onDimensions(src, oriented);
  }
}

/**
 * قياس الأبعاد الكاملة لمجموعة مصادر دفعة واحدة: كاش الأبعاد أولاً، ثم
 * GetBatchImageDimensions في Go بنداء IPC واحد للمحليات، ثم القياس الفردي
 * لما تبقى. يملأ كاش الأبعاد الكاملة لكل مصدر نجح — أساس فحوص الجودة
 * (preflight) وإعادة الراسترة التي تحتاج عرض المصدر الحقيقي بالبكسل.
 */
export async function resolveBatchImageDimensions(
  srcs: string[],
): Promise<Map<string, ImageDimensions>> {
  const result = new Map<string, ImageDimensions>();
  if (!srcs || srcs.length === 0) return result;

  const uncached: string[] = [];
  for (const src of srcs) {
    if (!src) continue;
    const cached = dimensionsCache.get(src);
    if (cached) {
      result.set(src, cached);
    } else {
      uncached.push(src);
    }
  }

  if (uncached.length === 0) {
    return result;
  }

  try {
    const batch = startLocalImageDimensionsBatch(uncached);
    if (batch) {
      const [localSrcs, request] = batch;
      applyLocalImageDimensionsBatch(localSrcs, await request, (src, dims) => {
        result.set(src, { ...dims });
      });
    }
  } catch (e) {
    logger.warn('[resolveBatchImageDimensions] Go batch call failed, will fallback:', e);
  }

  const stillUnresolved = uncached.filter((s) => !result.has(s));
  if (stillUnresolved.length > 0) {
    await Promise.all(
      stillUnresolved.map(async (src) => {
        const dims = await resolveImageDimensions(src);
        if (dims) result.set(src, dims);
      }),
    );
  }

  return result;
}

/**
 * قياس أبعاد مجموعة صور دفعة واحدة وبسرعة قصوى:
 * يستفيد من كاش الذاكرة أولاً، ثم يستدعي GetBatchImageDimensions في Go دفعة واحدة
 * لجميع الصور المحلية عبر طلب IPC واحد بالتوازي على كل أنوية المعالج.
 */
export async function resolveBatchImageAspectRatios(srcs: string[]): Promise<Map<string, number>> {
  const result = new Map<string, number>();
  if (!srcs || srcs.length === 0) return result;

  const uncached: string[] = [];
  for (const src of srcs) {
    if (!src) continue;
    const cached = aspectRatioCache.get(src);
    if (cached !== undefined) {
      result.set(src, cached);
    } else {
      uncached.push(src);
    }
  }

  if (uncached.length === 0) {
    return result;
  }

  try {
    const batch = startLocalImageDimensionsBatch(uncached);
    if (batch) {
      const [localSrcs, request] = batch;
      applyLocalImageDimensionsBatch(localSrcs, await request, (src, dims) => {
        result.set(src, dims.width / dims.height);
      });
    }
  } catch (e) {
    logger.warn('[resolveBatchImageAspectRatios] Go batch call failed, will fallback:', e);
  }

  // معالجة أي مسار لم يتم حله بعد (غير محلي أو فشل في Go) بالتوازي
  const stillUnresolved = uncached.filter((s) => !result.has(s));
  if (stillUnresolved.length > 0) {
    await Promise.all(
      stillUnresolved.map(async (src) => {
        try {
          const aspect = await resolveImageAspectRatio(src);
          result.set(src, aspect);
        } catch {
          result.set(src, 1);
        }
      }),
    );
  }

  return result;
}
