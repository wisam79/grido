import { MM_PER_INCH, pxToMm } from './units';

export interface PhysicalDimensionsMm {
  wMM: number;
  hMM: number;
}

export interface CropOutputMetrics {
  widthPx: number;
  heightPx: number;
  widthMm: number;
  heightMm: number;
  effectivePrintDpi: number | null;
  isLowResolution: boolean;
}

/**
 * تطبيع زاوية التدوير إلى أقرب ربع دورة ضمن {0, 90, 180, 270}.
 */
export function normalizeQuarterRotation(deg: number): 0 | 90 | 180 | 270 {
  if (!Number.isFinite(deg)) return 0;
  const normalized = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
  if (normalized === 90 || normalized === 180 || normalized === 270) {
    return normalized;
  }
  return 0;
}

/**
 * عكس نسبة العرض إلى الارتفاع للتبديل بين الوضع الطولي والعرضي.
 */
export function invertAspectRatio(ratio: number | undefined): number | undefined {
  if (ratio === undefined || !Number.isFinite(ratio) || ratio <= 0) return undefined;
  return 1 / ratio;
}

/**
 * مقارنة نسبتَي أبعاد ضمن تسامح رقمي صغير لتحديد الزر النشط بدقة.
 */
export function isAspectRatioClose(
  a: number | undefined,
  b: number | undefined,
  epsilon = 0.005,
): boolean {
  if (a === undefined && b === undefined) return true;
  if (
    a === undefined ||
    b === undefined ||
    !Number.isFinite(a) ||
    !Number.isFinite(b) ||
    a <= 0 ||
    b <= 0
  ) {
    return false;
  }
  return Math.abs(a - b) <= epsilon;
}

/**
 * حساب أبعاد المخرج بالبكسل والمليمتر والدقة الفعلية للطباعة (DPI) مع تحذير الدقة المنخفضة.
 */
export function computeCropOutputMetrics(
  widthPx: number,
  heightPx: number,
  dpi: number,
  targetPhysicalMm?: PhysicalDimensionsMm,
): CropOutputMetrics | null {
  if (!Number.isFinite(widthPx) || !Number.isFinite(heightPx) || widthPx <= 0 || heightPx <= 0) {
    return null;
  }

  const roundedW = Math.max(1, Math.round(widthPx));
  const roundedH = Math.max(1, Math.round(heightPx));
  const safeDpi = Number.isFinite(dpi) && dpi > 0 ? dpi : 300;
  const widthMm = pxToMm(roundedW, safeDpi);
  const heightMm = pxToMm(roundedH, safeDpi);

  let effectivePrintDpi: number | null = null;
  let isLowResolution = roundedW < 300 || roundedH < 300;

  if (
    targetPhysicalMm &&
    Number.isFinite(targetPhysicalMm.wMM) &&
    Number.isFinite(targetPhysicalMm.hMM) &&
    targetPhysicalMm.wMM > 0 &&
    targetPhysicalMm.hMM > 0
  ) {
    const dpiX = roundedW / (targetPhysicalMm.wMM / MM_PER_INCH);
    const dpiY = roundedH / (targetPhysicalMm.hMM / MM_PER_INCH);
    effectivePrintDpi = Math.round(Math.min(dpiX, dpiY));
    isLowResolution = effectivePrintDpi < 150;
  }

  return {
    widthPx: roundedW,
    heightPx: roundedH,
    widthMm,
    heightMm,
    effectivePrintDpi,
    isLowResolution,
  };
}
