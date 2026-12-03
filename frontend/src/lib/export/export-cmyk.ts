/**
 * export-cmyk.ts — تصدير TIFF (CMYK) وPDF (sRGB) عبر مسار الطباعة الخلفي.
 */
import * as domain from '@bindings/grido/internal/core/domain';
import { CancelPrintJob, ExportPrintSheet } from '@bindings/grido/internal/handlers/printhandler';

import {
  uploadPrintImage,
  withTimeout,
  EXPORT_TIMEOUT_MS,
} from '@/components/editor/print/print-transport';

import { createAbortHelpers } from '@/lib/abort';

import { exportCanvas } from './export-canvas';

import type Konva from 'konva';

export type CmykFormat = 'tiff';

export interface BackendSheetPrintRequestParams {
  imageSrc: string;
  paperWidthMM: number;
  paperHeightMM: number;
  dpi: number;
  backgroundColor: string;
}

export interface CmykPrintRequestParams extends BackendSheetPrintRequestParams {
  format: CmykFormat;
}

const { abortError, throwIfAborted } = createAbortHelpers('تم إلغاء التصدير');

function createJobId(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function buildSingleSheetPrintRequest(
  params: BackendSheetPrintRequestParams,
  colorSpace: 'cmyk' | 'sRGB',
  exportFormat: 'tiff' | 'pdf',
): domain.PrintRequest {
  const landscape = params.paperWidthMM > params.paperHeightMM;
  return domain.PrintRequest.createFrom({
    paperWidthMM: params.paperWidthMM,
    paperHeightMM: params.paperHeightMM,
    marginMM: 0,
    gapMM: 0,
    dpi: params.dpi,
    backgroundColor: params.backgroundColor,
    showCutLines: false,
    colorSpace,
    exportFormat,
    orientation: landscape ? 'landscape' : 'portrait',
    cutLines: [],
    items: [
      domain.PrintItem.createFrom({
        imageSrc: params.imageSrc,
        x: 0,
        y: 0,
        w: params.paperWidthMM,
        h: params.paperHeightMM,
        filter: 'none',
        brightness: 100,
        contrast: 100,
        saturation: 100,
        zoom: 1,
        dragX: 0,
        dragY: 0,
        copies: 1,
        copyCols: 1,
        copyStepX: 0,
        copyStepY: 0,
      }),
    ],
  });
}

/**
 * يبني طلب طباعة TIFF/CMYK لعنصر واحد يملأ الورقة تماماً.
 */
export function buildCmykPrintRequest(params: CmykPrintRequestParams): domain.PrintRequest {
  return buildSingleSheetPrintRequest(params, 'cmyk', 'tiff');
}

/**
 * يبني طلب تصدير PDF (sRGB) بمقاس فيزيائي دقيق لعنصر واحد يملأ الورقة تماماً.
 */
export function buildPdfPrintRequest(params: BackendSheetPrintRequestParams): domain.PrintRequest {
  return buildSingleSheetPrintRequest(params, 'sRGB', 'pdf');
}

/** اسم ملف آمن من مسار Go المطلق. */
export function basename(filePath: string): string {
  return String(filePath).split(/[\\/]/).pop() || '';
}

export interface RunCmykExportParams {
  stage: Konva.Stage | null;
  format?: CmykFormat;
  dpi: number;
  paperWidthMM: number;
  paperHeightMM: number;
  backgroundColor: string;
  signal?: AbortSignal;
}

export type RunPdfExportParams = Omit<RunCmykExportParams, 'format'>;

export interface CmykExportResult {
  blob: Blob;
  sourceFilename: string;
}

export type BackendSheetExportResult = CmykExportResult;

export function isTiffBlobSignature(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  const littleEndian =
    bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 0x2a && bytes[3] === 0x00;
  const bigEndian =
    bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0x00 && bytes[3] === 0x2a;
  const littleBigTiff =
    bytes.length >= 8 &&
    bytes[0] === 0x49 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x2b &&
    bytes[3] === 0x00;
  const bigBigTiff =
    bytes.length >= 8 &&
    bytes[0] === 0x4d &&
    bytes[1] === 0x4d &&
    bytes[2] === 0x00 &&
    bytes[3] === 0x2b;
  return littleEndian || bigEndian || littleBigTiff || bigBigTiff;
}

export function isPdfBlobSignature(bytes: Uint8Array): boolean {
  return (
    bytes.length >= 5 &&
    bytes[0] === 0x25 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x44 &&
    bytes[3] === 0x46 &&
    bytes[4] === 0x2d
  );
}

export async function assertValidTiffBlob(blob: Blob, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  if (blob.size < 4) {
    throw new Error('ملف CMYK TIFF الناتج فارغ أو غير مكتمل');
  }
  const signature = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  throwIfAborted(signal);
  if (!isTiffBlobSignature(signature)) {
    throw new Error('ملف CMYK الناتج ليس TIFF صالحاً');
  }
}

export async function assertValidPdfBlob(blob: Blob, signal?: AbortSignal): Promise<void> {
  throwIfAborted(signal);
  if (blob.size < 5) {
    throw new Error('ملف PDF الناتج فارغ أو غير مكتمل');
  }
  const signature = new Uint8Array(await blob.slice(0, 8).arrayBuffer());
  throwIfAborted(signal);
  if (!isPdfBlobSignature(signature)) {
    throw new Error('الملف الناتج ليس PDF صالحاً');
  }
}

async function fetchBackendExportBlob(
  sourceFilename: string,
  kind: 'tiff' | 'pdf',
  signal?: AbortSignal,
): Promise<Blob> {
  const label = kind === 'pdf' ? 'PDF' : 'CMYK';
  if (typeof window === 'undefined' || !window.location?.origin) {
    throw new Error(`بيئة التشغيل لا تسمح بقراءة ملف ${label} الناتج`);
  }
  throwIfAborted(signal);
  const response = await fetch(
    `${window.location.origin}/local-image/${encodeURIComponent(sourceFilename)}`,
    { signal },
  );
  if (!response.ok) {
    throw new Error(`تعذر قراءة ملف ${label} الناتج (HTTP ${response.status})`);
  }
  const blob = await response.blob();
  if (kind === 'pdf') {
    await assertValidPdfBlob(blob, signal);
    return blob.type === 'application/pdf' ? blob : new Blob([blob], { type: 'application/pdf' });
  }
  await assertValidTiffBlob(blob, signal);
  return blob.type === 'image/tiff' ? blob : new Blob([blob], { type: 'image/tiff' });
}

function uploadPrintImageWithSignal(blob: Blob, signal?: AbortSignal): Promise<string> {
  // print-transport لا يملك معامل signal بعد؛ السباق يوقف هذه الجولة ويمنعها من
  // متابعة IPC، بينما طلب HTTP نفسه ينتهي وفق مهلة النقل الحالية.
  if (!signal) return uploadPrintImage(blob);
  throwIfAborted(signal);
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (callback: () => void) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener('abort', onAbort);
      callback();
    };
    const onAbort = () => finish(() => reject(abortError(signal)));
    signal.addEventListener('abort', onAbort, { once: true });
    uploadPrintImage(blob).then(
      (value) => finish(() => resolve(value)),
      (error) => finish(() => reject(error)),
    );
  });
}

async function runBackendSheetExport(
  params: RunPdfExportParams,
  kind: 'tiff' | 'pdf',
): Promise<BackendSheetExportResult> {
  const signal = params.signal;
  throwIfAborted(signal);

  const pngBlob = await exportCanvas('png', 1, params.stage);
  throwIfAborted(signal);
  if (!pngBlob || pngBlob.size === 0) {
    throw new Error('تعذر التقاط التصميم للتصدير');
  }

  const imageSrc = await uploadPrintImageWithSignal(pngBlob, signal);
  throwIfAborted(signal);

  const jobId = createJobId(kind === 'pdf' ? 'pdf' : 'cmyk');
  const request =
    kind === 'pdf'
      ? buildPdfPrintRequest({
          imageSrc,
          paperWidthMM: params.paperWidthMM,
          paperHeightMM: params.paperHeightMM,
          dpi: params.dpi,
          backgroundColor: params.backgroundColor,
        })
      : buildCmykPrintRequest({
          imageSrc,
          paperWidthMM: params.paperWidthMM,
          paperHeightMM: params.paperHeightMM,
          dpi: params.dpi,
          backgroundColor: params.backgroundColor,
          format: 'tiff',
        });
  // الربط المولد الحالي لا يعلن JobID بعد، لكن عقد Go الحي يقبله. نضيفه
  // دون تعديل الربطات المحمية حتى تتم إعادة توليدها من الوكيل المتكامل.
  Object.assign(request, { jobId });

  let abortRequested = false;
  const onAbort = () => {
    abortRequested = true;
    // إلغاء المهمة المملوكة لهذه الجولة فقط؛ لا نلمس مهام حوار الطباعة العامة.
    void CancelPrintJob(jobId).catch(() => {});
  };
  signal?.addEventListener('abort', onAbort, { once: true });

  const label = kind === 'pdf' ? 'تصدير PDF' : 'تصدير CMYK';
  let result: domain.PrintResult;
  try {
    const exportPromise = ExportPrintSheet(request);
    const abortableExport =
      signal && typeof exportPromise.cancelOn === 'function'
        ? exportPromise.cancelOn(signal)
        : exportPromise;
    result = await withTimeout(abortableExport, EXPORT_TIMEOUT_MS, label);
  } catch (error) {
    if (abortRequested || signal?.aborted) throw abortError(signal);
    throw error;
  } finally {
    signal?.removeEventListener('abort', onAbort);
  }

  throwIfAborted(signal);
  if (!result?.success || !result.filePath) {
    throw new Error(result?.error || (kind === 'pdf' ? 'فشل توليد ملف PDF' : 'فشل توليد ملف CMYK'));
  }

  const name = basename(result.filePath);
  const validExt = kind === 'pdf' ? /\.pdf$/i.test(name) : /\.tiff?$/i.test(name);
  if (!name || !validExt) {
    throw new Error(
      kind === 'pdf' ? 'مسار ملف PDF الناتج غير صالح' : 'مسار ملف CMYK TIFF الناتج غير صالح',
    );
  }

  const blob = await fetchBackendExportBlob(name, kind, signal);
  throwIfAborted(signal);
  return { blob, sourceFilename: name };
}

/** ينفّذ تصدير TIFF/CMYK كاملاً ويعيد ملفاً حقيقياً غير فارغ. */
export async function runCmykExport(params: RunCmykExportParams): Promise<CmykExportResult> {
  return runBackendSheetExport(params, 'tiff');
}

/** ينفّذ تصدير PDF (sRGB) بالمقاس الفيزيائي الدقيق ويعيد ملفاً حقيقياً غير فارغ. */
export async function runPdfExport(params: RunPdfExportParams): Promise<BackendSheetExportResult> {
  return runBackendSheetExport(params, 'pdf');
}
