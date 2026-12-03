import { renderHook, act, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import { SetTaskbarProgress } from '@bindings/grido/app';
import {
  CancelPrintJob,
  CancelSpoolJob,
  ExportPrintSheet,
  GetDefaultPrinterName,
  PrintNative,
  PrintDirect,
  PollJobStatus,
  ResolvePrinterPlan,
} from '@bindings/grido/internal/handlers/printhandler';

import { uploadPrintImage } from '../src/components/editor/print/print-transport';
import {
  usePrintExport,
  type PrintExportContext,
  type PrintExecuteOptions,
} from '../src/components/editor/print/use-print-export';
import * as imageDimensions from '../src/lib/canvas/image-dimensions';
import { captureStageBlob } from '../src/lib/canvas/konva-export-utils';
import { useEditorStore } from '../src/lib/editor-store';
import * as exportProject from '../src/lib/export/export-project';

import type { usePrintLayout } from '../src/hooks/use-print-layout';
import type { CanvasSlot } from '../src/lib/store/types';

// ─────────────────────────────────────────────────────────────────────────────
// print-export-payload.test.ts — عقد حمولة الطباعة (PrintRequest Contract)
//
// يقفل الانحدارات التي كشفتها المراجعة المعمارية بعد تفكيك use-print-export.ts:
//   1. صيغة الإخراج: 'jpeg' (وليس 'png') — PNG على ورقة 50MP أثقل بمرات داخل WebView2.
//   2. خلفية الورقة: لون كانفاس المستخدم (وليس أبيض صلباً) — سلامة تصدير الكولاج.
//   3. الأبعاد والعناصر وعلامات القص والاتجاه تُمرَّر كما هي إلى Go.
//   4. تسلسل الإنهاء الآمن: onDone وتحرير pointerEvents قبل إطلاق حوار الطباعة.
//   5. حارس حدود الورقة يمنع الإرسال بدل القصّ الصامت في Go.
//   6. عقد الطباعة المباشرة (GDI): sRGB فقط — وأي فشل يسقط بأمان لحوار النظام.
//
// المحاكاة على هوية الوحدة الفعلية (@bindings/grido/internal/handlers/printhandler)
// لا على جسر wailsjs/**، لأن المحرك يستورد الربطات المولدة مباشرةً.
// ─────────────────────────────────────────────────────────────────────────────

vi.mock('../src/lib/canvas/stage-context', () => ({
  useStageRef: () => ({ current: {} }),
}));

vi.mock('../src/lib/canvas/konva-export-utils', () => ({
  captureStageBlob: vi.fn(async () => new Blob(['png-bytes'], { type: 'image/png' })),
}));

vi.mock('../src/components/editor/print/print-transport', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../src/components/editor/print/print-transport')>();
  return {
    ...actual,
    uploadPrintImage: vi.fn(async () => '/local-image/print_upload_mock.png'),
  };
});

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

vi.mock('@bindings/grido/internal/handlers/printhandler', () => ({
  ExportPrintSheet: vi.fn(() =>
    Promise.resolve({ success: true, filePath: 'C:/mock/sheet.png', htmlDoc: '' }),
  ),
  GetDefaultPrinterName: vi.fn(() => Promise.resolve('Default Printer')),
  PrintNative: vi.fn(() => Promise.resolve({ success: true })),
  PrintDirect: vi.fn(() =>
    Promise.resolve({ success: true, jobId: 0, status: 'Printed', error: '' }),
  ),
  PollJobStatus: vi.fn(() =>
    Promise.resolve({
      success: true,
      jobId: 0,
      status: 'Completed',
      code: 'COMPLETED',
      terminal: true,
      error: '',
    }),
  ),
  ResolvePrinterPlan: vi.fn(() =>
    Promise.resolve({
      success: true,
      code: 'EXACT',
      appliedFormName: '',
      appliedPaperId: 0,
      paperWidthMM: 210,
      paperHeightMM: 297,
      scale: 1,
      fallbackReason: '',
    }),
  ),
  CancelSpoolJob: vi.fn(() => Promise.resolve(undefined)),
  GetSupportedPapers: vi.fn(() => Promise.resolve({ success: true, papers: [], error: '' })),
  CancelPrintJob: vi.fn(() => Promise.resolve(undefined)),
}));

// طلب GDI المولّد createFrom يُمرَّر كما هو حتى تظل التأكيدات على القيم المرسلة
// (مع تمرير بقية النماذج الحقيقية — بنّاء الحمولة يستخدمها للتصدير الفعلي)
vi.mock('@bindings/grido/internal/core/domain', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@bindings/grido/internal/core/domain')>();
  return {
    ...actual,
    DirectPrintRequest: { createFrom: vi.fn((input: unknown) => input) },
  };
});

vi.mock('@bindings/grido/app', () => ({
  SetTaskbarProgress: vi.fn(() => Promise.resolve()),
  LogFrontendError: vi.fn(() => Promise.resolve()),
}));

const mockExportPrintSheet = vi.mocked(ExportPrintSheet);
const mockPrintNative = vi.mocked(PrintNative);
const mockPrintDirect = vi.mocked(PrintDirect);
const mockPollJobStatus = vi.mocked(PollJobStatus);
const mockResolvePrinterPlan = vi.mocked(ResolvePrinterPlan);
const mockToastError = vi.mocked(toast.error);
const mockToastSuccess = vi.mocked(toast.success);
const mockToastWarning = vi.mocked(toast.warning);

/** شبكة طباعة بمقاسات ثابتة: خانة واحدة في الورقة (14mm هامش داخلي + 90×120mm صورة) */
const makeLayout = (overrides: Partial<Record<string, unknown>> = {}) =>
  ({
    imageWidthMM: 90,
    imageHeightMM: 120,
    gapMM: 2,
    actualCopies: 1,
    paperWidth: 210,
    paperHeight: 297,
    grid: {
      safeCols: 2,
      actualRows: 1,
      gridWidth: 182,
      gridHeight: 120,
      offsetX: 14,
      offsetY: 14,
      cellWidth: 92,
      cellHeight: 122,
    },
    ...overrides,
  }) as unknown as ReturnType<typeof usePrintLayout>;

/** خانة كولاج واحدة تغطي الكانفاس بالكامل (الإحداثيات نسبية 0..1 بنمط مشروع Grido) */
const SLOT_SRC = '/local-image/slot-a.png';
const makeSlots = (): CanvasSlot[] => [
  {
    id: 'slot-1',
    cellIndex: 0,
    x: 0,
    y: 0,
    w: 1,
    h: 1,
    imageSrc: SLOT_SRC,
    filter: 'none',
    brightness: 100,
    contrast: 100,
    saturation: 100,
    zoom: 1,
    dragX: 0,
    dragY: 0,
  },
];

const makeContext = (overrides: Partial<PrintExportContext> = {}): PrintExportContext => ({
  layout: makeLayout(),
  mode: 'collage',
  elements: [],
  slots: makeSlots(),
  canvasWidth: 900,
  canvasHeight: 1200,
  backgroundColor: '#123456',
  collageTemplate: null,
  collageMargin: 0,
  collageGap: 0,
  collageRadius: 0,
  collageStrokeWidth: 0,
  collageStrokeColor: '#000000',
  collageShowCutLines: true,
  collageShowEndCutLine: true,
  printDpi: 300,
  printShowCutLines: true,
  printShowEndCutLine: true,
  printCutLineStyle: 'dashed',
  printOrientation: 'landscape',
  ...overrides,
});

async function runPrint(
  context: PrintExportContext,
  onDone: () => void = () => {},
  options?: PrintExecuteOptions,
) {
  const { result } = renderHook((props: PrintExportContext) => usePrintExport(props), {
    initialProps: context,
  });
  await act(async () => {
    await result.current.handlePrint(5, onDone, options);
  });
  return result;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const makeCaptureContext = (): PrintExportContext =>
  makeContext({ mode: 'single', slots: [], backgroundColor: 'transparent' });

class FakeImage {
  static decodedWidth = 800;
  static decodedHeight = 600;
  static fail = false;
  crossOrigin = 'anonymous';
  naturalWidth = FakeImage.decodedWidth;
  naturalHeight = FakeImage.decodedHeight;
  width = 800;
  height = 600;
  onload: (() => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  private _src = '';
  set src(v: string) {
    this._src = v;
    queueMicrotask(() =>
      FakeImage.fail ? this.onerror?.(new Error('decode failed')) : this.onload?.(),
    );
  }
  get src() {
    return this._src;
  }
}

describe('عقد حمولة الطباعة (PrintRequest Contract)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.clearAllTimers();
    vi.useRealTimers();
    FakeImage.decodedWidth = 800;
    FakeImage.decodedHeight = 600;
    FakeImage.fail = false;
    mockResolvePrinterPlan.mockResolvedValue({
      success: true,
      code: 'EXACT',
      appliedFormName: '',
      appliedPaperId: 0,
      paperWidthMM: 210,
      paperHeightMM: 297,
      scale: 1,
      fallbackReason: '',
    } as Awaited<ReturnType<typeof ResolvePrinterPlan>>);
    mockPrintDirect.mockResolvedValue({
      success: true,
      jobId: 0,
      status: 'Printed',
      error: '',
    } as Awaited<ReturnType<typeof PrintDirect>>);
    mockPollJobStatus.mockResolvedValue({
      success: true,
      jobId: 0,
      status: 'Completed',
      code: 'COMPLETED',
      terminal: true,
      error: '',
    } as Awaited<ReturnType<typeof PollJobStatus>>);
    vi.stubGlobal('Image', FakeImage);
    document.body.style.pointerEvents = '';
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    document.body.style.pointerEvents = '';
  });

  it.each(['cold', 'warm'] as const)(
    'R-04: uses decoded images with a %s cache and the fitted print size',
    async (cache) => {
      const cached = vi
        .spyOn(imageDimensions, 'getCachedImageDimensions')
        .mockReturnValue(cache === 'warm' ? { width: 9000, height: 9000 } : undefined);
      const oldZoom = useEditorStore.getState().canvasZoom;
      try {
        FakeImage.decodedWidth = 1200;
        FakeImage.decodedHeight = 1200;
        const context = makeContext({
          canvasWidth: 4800,
          canvasHeight: 4800,
          printDpi: 600,
          layout: makeLayout({ imageWidthMM: 101.6, imageHeightMM: 101.6 }),
        });
        for (const viewportZoom of [0.25, 1, 4]) {
          useEditorStore.setState({ canvasZoom: viewportZoom });
          await runPrint(context, undefined, { directPrint: false });
        }
        expect(mockExportPrintSheet).toHaveBeenCalledTimes(3);
        expect(mockToastWarning).not.toHaveBeenCalled();
        await runPrint(
          { ...context, slots: context.slots.map((slot) => ({ ...slot, zoom: 2 })) },
          undefined,
          { directPrint: false },
        );
        expect(mockExportPrintSheet).toHaveBeenCalledTimes(4);
        expect(mockToastWarning).toHaveBeenCalledWith(expect.stringContaining('≈ 150DPI'));
        expect(cached).not.toHaveBeenCalled();
      } finally {
        cached.mockRestore();
        useEditorStore.setState({ canvasZoom: oldZoom });
      }
    },
  );

  it.each(['sRGB', 'CMYK'] as const)(
    'R-04: unreadable sources block %s output and direct printing',
    async (printColorSpace) => {
      FakeImage.fail = true;
      const result = await runPrint(makeContext({ printColorSpace }));
      expect(mockExportPrintSheet).not.toHaveBeenCalled();
      expect(mockPrintDirect).not.toHaveBeenCalled();
      expect(mockToastError).toHaveBeenCalledWith(
        expect.stringContaining('تعذر قراءة صورة الخانة'),
      );
      expect(result.current.isExporting).toBe(false);
    },
  );

  it('R-04: empty slots remain warnings, not print blockers', async () => {
    await runPrint(
      makeContext({ slots: makeSlots().map((slot) => ({ ...slot, imageSrc: undefined })) }),
    );
    expect(mockExportPrintSheet).toHaveBeenCalledTimes(1);
    expect(mockToastWarning).toHaveBeenCalledWith(expect.stringContaining('فارغة'));
    expect(mockToastError).not.toHaveBeenCalled();
  });

  it.each([
    { decoration: 'fill', bgColor: '#224466', collageStrokeWidth: 0 },
    { decoration: 'border', bgColor: undefined, collageStrokeWidth: 5 },
  ])('exports imageless $decoration slots with repeated-copy data', async (style) => {
    // Decoration must not go through image decoding (or need a synthetic source).
    FakeImage.fail = true;
    await runPrint(
      makeContext({
        layout: makeLayout({ actualCopies: 2 }),
        slots: makeSlots().map((slot) => ({
          ...slot,
          imageSrc: undefined,
          bgColor: style.bgColor,
        })),
        collageRadius: 12,
        collageStrokeWidth: style.collageStrokeWidth,
        collageStrokeColor: '#112233',
      }),
    );

    expect(mockExportPrintSheet).toHaveBeenCalledTimes(1);
    expect(mockToastError).not.toHaveBeenCalled();
    expect(mockExportPrintSheet).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [
          expect.objectContaining({
            imageSrc: '',
            bgColor: style.bgColor || '',
            x: 14,
            y: 14,
            w: 90,
            h: 120,
            borderWidthMM: style.collageStrokeWidth / 10,
            borderColor: '#112233',
            copies: 2,
            copyCols: 2,
            copyStepX: 92,
            copyStepY: 122,
          }),
        ],
      }),
    );
  });

  it('keeps mixed images and fills while skipping unstyled empties in repeated copies', async () => {
    const photo = makeSlots()[0];
    await runPrint(
      makeContext({
        layout: makeLayout({ actualCopies: 2 }),
        slots: [
          { ...photo, w: 0.5 },
          { ...photo, id: 'fill', imageSrc: undefined, bgColor: '#ff8800', x: 0.5, w: 0.5 },
          { ...photo, id: 'empty', imageSrc: undefined },
        ],
      }),
    );

    expect(mockExportPrintSheet).toHaveBeenCalledTimes(1);
    const payload = mockExportPrintSheet.mock.calls[0][0];
    expect(payload.items).toHaveLength(2);
    expect(payload.items.map((item) => item.imageSrc)).toEqual([SLOT_SRC, '']);
    expect(payload.items[1].bgColor).toBe('#ff8800');
    for (const item of payload.items) {
      expect(item.copies).toBe(2);
      expect(item.copyCols).toBe(2);
    }
  });

  it('still rejects an unreadable source when the same slot has decoration', async () => {
    FakeImage.fail = true;
    await runPrint(
      makeContext({
        slots: makeSlots().map((slot) => ({ ...slot, bgColor: '#224466' })),
        collageStrokeWidth: 5,
      }),
    );

    expect(mockExportPrintSheet).not.toHaveBeenCalled();
    expect(mockPrintDirect).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining('تعذر قراءة صورة الخانة'));
  });

  it('يرسل PNG في sRGB عند اختيار outputFormat صراحةً (تعديل القرار المحمي 4 — جلسة 1.67)', async () => {
    await runPrint(makeContext({ printOutputFormat: 'png' }));

    expect(mockExportPrintSheet).toHaveBeenCalledWith(
      expect.objectContaining({
        exportFormat: 'png',
        colorSpace: 'sRGB',
      }),
    );
  });

  it('يرسل الصيغة JPEG وخلفية الكولاج وأبعاد الورقة والعناصر وعلامات القص', async () => {
    await runPrint(makeContext());

    expect(mockExportPrintSheet).toHaveBeenCalledTimes(1);
    expect(mockExportPrintSheet).toHaveBeenCalledWith(
      expect.objectContaining({
        // 1) الصيغة: JPEG يبقى الافتراضي (حارس الانحدار) — PNG يصبح اختيارياً فقط
        exportFormat: 'jpeg',
        // 2) خلفية الورقة من لون كانفاس المستخدم — لا أبيض صلباً
        backgroundColor: '#123456',
        // 3) أبعاد الورقة والهوامش وعلامات القص والاتجاه
        paperWidthMM: 210,
        paperHeightMM: 297,
        marginMM: 5,
        gapMM: 2,
        dpi: 300,
        showCutLines: true,
        cutLineStyle: 'dashed',
        colorSpace: 'sRGB',
        orientation: 'landscape',
        // 4) عناصر الورقة: خانة الكولاج بمقاساتها المحسوبة بالمليمتر
        items: [
          expect.objectContaining({
            imageSrc: SLOT_SRC,
            x: 14,
            y: 14,
            w: 90,
            h: 120,
            copies: 1,
            copyCols: 2,
            slotAspect: 0.75,
          }),
        ],
      }),
    );

    const payload = mockExportPrintSheet.mock.calls[0][0] as unknown as {
      cutLines: Array<Record<string, unknown>>;
      items: Array<{ imageSrc: string }>;
      composition?: unknown;
    };
    expect(payload.items).toHaveLength(1);
    expect(payload.cutLines.length).toBeGreaterThan(0);
    expect(typeof payload.cutLines[0].x1).toBe('number');
    expect(typeof payload.cutLines[0].y2).toBe('number');

    // 5) 🖨️ حارس انحدار v1.16.0: تمرير مفتاح `composition: undefined` عبر
    // createFrom المولّد يبني CanvasComposition أصفاراً (Nullable+default {})
    // فيرفضه Go («يجب أن تكون أكبر من صفر») ويفشل كل تصدير. المفتاح يجب أن
    // يُحذف كلياً حين لا يوجد تركيب حقيقي.
    expect(payload.composition).toBeUndefined();
  });

  it('يحرّر pointerEvents ويسلّم onDone بعد نجاح التصدير (تسلسل الإنهاء الآمن)', async () => {
    const teardown: {
      pointerEvents: string | null;
      exportCalls: number;
      printNativeCalls: number;
    } = {
      pointerEvents: null,
      exportCalls: -1,
      printNativeCalls: -1,
    };
    const onDone = vi.fn(() => {
      teardown.pointerEvents = document.body.style.pointerEvents;
      teardown.exportCalls = mockExportPrintSheet.mock.calls.length;
      teardown.printNativeCalls = mockPrintNative.mock.calls.length;
    });

    const result = await runPrint(makeContext(), onDone, { directPrint: false });

    expect(onDone).toHaveBeenCalledTimes(1);
    // onDone يُنادى بعد نجاح ExportPrintSheet وقبل أي إطلاق لحوار الطباعة
    expect(teardown.exportCalls).toBe(1);
    // لا يبقى أي قفل pointer-events على الصفحة لحظة إغلاق الحوار
    expect(teardown.pointerEvents).toBe('');
    // ولم تبدأ الطباعة التراجعية قبل إغلاق الحوار (تسلسل الإنهاء الآمن)
    expect(teardown.printNativeCalls).toBe(0);
    expect(result.current.isExporting).toBe(false);
  });

  it('يطبّق الخلفية الاحتياطية والاتجاه الافتراضي عند غياب القيم', async () => {
    await runPrint(
      makeContext({ backgroundColor: '', printOrientation: undefined, collageShowCutLines: false }),
    );

    expect(mockExportPrintSheet).toHaveBeenCalledTimes(1);
    expect(mockExportPrintSheet).toHaveBeenCalledWith(
      expect.objectContaining({
        backgroundColor: '#ffffff',
        orientation: 'portrait',
        showCutLines: false,
      }),
    );
  });

  it('يمنع الإرسال إلى Go برسالة عربية عند تجاوز العنصر لحدود الورقة', async () => {
    const result = await runPrint(makeContext({ layout: makeLayout({ imageWidthMM: 300 }) }));

    expect(mockExportPrintSheet).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalledWith(
      expect.stringContaining('لا يمكن التصدير: بعض خلايا الكولاج تتجاوز حدود الورقة'),
    );
    expect(result.current.isExporting).toBe(false);
  });

  // ─── RV-16-H1: نمط خطوط القص المختار يُرسل في وضع الكولاج أيضاً ───
  it('يرسل نمط خطوط القص الذي اختاره المستخدم في وضع الكولاج (لا «متقطع» مفروض)', async () => {
    await runPrint(makeContext({ printCutLineStyle: 'solid' }));

    expect(mockExportPrintSheet).toHaveBeenCalledTimes(1);
    expect(mockExportPrintSheet).toHaveBeenCalledWith(
      expect.objectContaining({ cutLineStyle: 'solid' }),
    );
  });

  it('يسقط إلى «متقطع» فقط عند غياب النمط كلياً', async () => {
    await runPrint(makeContext({ printCutLineStyle: undefined }));

    expect(mockExportPrintSheet).toHaveBeenCalledWith(
      expect.objectContaining({ cutLineStyle: 'dashed' }),
    );
  });

  // ─── RV-16-M3: الحارس يفحص الحدود بعد توسيع النسخ الشبكية ───
  it('يقبل شبكة نسخ موسّعة تبقى داخل الورقة (الحارس يحسب آخر خلية لا الأولى)', async () => {
    // نسختان في عمودين: أقصى امتداد = 14 + 1×92 + 90 = 196مم ≤ 210مم
    const result = await runPrint(
      makeContext({
        layout: makeLayout({
          actualCopies: 2,
          grid: {
            safeCols: 2,
            actualRows: 1,
            gridWidth: 182,
            gridHeight: 120,
            offsetX: 14,
            offsetY: 14,
            cellWidth: 92,
            cellHeight: 122,
          },
        }),
      }),
    );

    expect(mockExportPrintSheet).toHaveBeenCalledTimes(1);
    const payload = mockExportPrintSheet.mock.calls[0][0] as {
      items: Array<{ copies?: number; copyCols?: number }>;
    };
    expect(payload.items[0].copies).toBe(2);
    expect(payload.items[0].copyCols).toBe(2);
    expect(result.current.isExporting).toBe(false);
  });

  it('يمنع شبكة نسخ موسّعة تتجاوز حدود الورقة وإن كانت أول خلية داخلها', async () => {
    // أول خلية تنتهي عند 14+90=104مم (كانت تمر بالحارس القديم) لكن خطوة
    // النسخ 300مم تدفع الخلية الثانية إلى 14+300+90=404مم خارج الورقة
    const result = await runPrint(
      makeContext({
        layout: makeLayout({
          actualCopies: 2,
          grid: {
            safeCols: 2,
            actualRows: 1,
            gridWidth: 690,
            gridHeight: 120,
            offsetX: 14,
            offsetY: 14,
            cellWidth: 300,
            cellHeight: 122,
          },
        }),
      }),
    );

    expect(mockExportPrintSheet).not.toHaveBeenCalled();
    expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining('تتجاوز حدود الورقة'));
    expect(result.current.isExporting).toBe(false);
  });

  // ─── عقد الطباعة المباشرة (GDI Direct Spooling) ───

  it('passes the scoped token to PrintDirect and confirms completion only after polling', async () => {
    vi.useFakeTimers();
    const onDone = vi.fn();
    mockPrintDirect.mockResolvedValueOnce({ success: true, jobId: 101 } as Awaited<
      ReturnType<typeof PrintDirect>
    >);
    const { result } = renderHook(() => usePrintExport(makeContext({ printColorSpace: 'sRGB' })));
    let attempt!: Promise<void>;
    act(() => {
      attempt = result.current.executePrint(5, onDone, {
        directPrint: true,
        printerName: 'HP LaserJet',
      });
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1700);
      await attempt;
    });

    expect(mockPrintDirect).toHaveBeenCalledTimes(1);
    expect(mockPrintDirect).toHaveBeenCalledWith(
      expect.objectContaining({
        jobId: expect.stringMatching(/^print-direct-/),
        printerName: 'HP LaserJet',
        filePath: 'C:/mock/sheet.png',
        paperWidthMM: 210,
        paperHeightMM: 297,
        orientation: 'landscape',
        copies: 1,
        color: true,
        // هامش 5مم ⇒ ليست بلا حواف
        borderless: false,
      }),
    );
    // النجاح المباشر لا يمر بحوار النظام إطلاقاً
    expect(mockPrintNative).not.toHaveBeenCalled();
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(mockToastSuccess).toHaveBeenCalledWith(
      expect.stringContaining('أبلغ طابور الطباعة بانتهاء المهمة #101'),
    );
  });

  it.each([
    { borderlessOption: true, expectedBorderless: true },
    { borderlessOption: false, expectedBorderless: false },
    { borderlessOption: undefined, expectedBorderless: false },
  ])(
    'يمرر borderless=$expectedBorderless بناءً على خيار الورقة لا الهامش',
    async ({ borderlessOption, expectedBorderless }) => {
      const { result } = renderHook((props: PrintExportContext) => usePrintExport(props), {
        initialProps: makeContext({ printColorSpace: 'sRGB' }),
      });
      await act(async () => {
        await result.current.handlePrint(0, () => {}, {
          directPrint: true,
          printerName: 'X',
          borderless: borderlessOption,
        });
      });

      expect(mockPrintDirect).toHaveBeenCalledWith(
        expect.objectContaining({ borderless: expectedBorderless }),
      );
    },
  );

  it('يمرر paperId و formName إلى PrintDirect لفرض مقاس الورق المعتمد', async () => {
    const { result } = renderHook((props: PrintExportContext) => usePrintExport(props), {
      initialProps: makeContext({ printColorSpace: 'sRGB' }),
    });
    await act(async () => {
      await result.current.handlePrint(0, () => {}, {
        directPrint: true,
        printerName: 'Epson L805',
        formName: '10 x 15 cm (4 x 6 in)',
        paperId: 260,
      });
    });

    expect(mockPrintDirect).toHaveBeenCalledWith(
      expect.objectContaining({
        printerName: 'Epson L805',
        formName: '10 x 15 cm (4 x 6 in)',
        paperId: 260,
      }),
    );
  });

  it('لا يستدعي PrintDirect أبداً مع فضاء CMYK (GDI يرسم RGB فقط)', async () => {
    // مخرج CMYK يُصدَّر TIFF بفصل أحبار لا يفكّه المحرك — الطلب المباشر يُتجاهل
    // ويسقط لمسار حوار النظام (المُجدوَل بعد أنيميشن الإغلاق).
    await runPrint(makeContext({ printColorSpace: 'CMYK' }), () => {}, {
      directPrint: true,
      printerName: 'HP LaserJet',
    });

    expect(mockExportPrintSheet).toHaveBeenCalledWith(
      expect.objectContaining({ exportFormat: 'tiff', colorSpace: 'CMYK' }),
    );
    expect(mockPrintDirect).not.toHaveBeenCalled();
  });

  it('عند فشل الطباعة المباشرة: يعرض تنبيهاً صريحاً بالخطأ للمستخدم دون حوار المتصفح', async () => {
    mockPrintDirect.mockResolvedValueOnce({
      success: false,
      jobId: 0,
      status: '',
      error: 'OpenPrinter failed: 5',
    } as Awaited<ReturnType<typeof PrintDirect>>);

    await runPrint(makeContext({ printColorSpace: 'sRGB' }), () => {}, {
      printerName: 'HP LaserJet',
    });

    expect(mockToastError).toHaveBeenCalledWith(expect.stringContaining('تعذرت الطباعة'));
    expect(mockExportPrintSheet).toHaveBeenCalledTimes(1);
  });

  it('يمرر اسم قالب الورق (formName) إلى طلب PrintDirect عند توفره', async () => {
    await runPrint(makeContext({ printColorSpace: 'sRGB' }), () => {}, {
      directPrint: true,
      printerName: 'Epson L8050',
      formName: 'A4 (Borderless)',
    });

    expect(mockPrintDirect).toHaveBeenCalledTimes(1);
    expect(mockPrintDirect).toHaveBeenCalledWith(
      expect.objectContaining({
        printerName: 'Epson L8050',
        formName: 'A4 (Borderless)',
      }),
    );
  });

  it('يراقب حالة المهمة خلفياً عبر PollJobStatus بعد نجاح إرسال PrintDirect', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    try {
      mockPrintDirect.mockResolvedValueOnce({
        success: true,
        jobId: 88,
        status: 'Spooling',
        error: '',
      } as Awaited<ReturnType<typeof PrintDirect>>);

      const { result } = renderHook(() => usePrintExport(makeContext({ printColorSpace: 'sRGB' })));
      let attempt!: Promise<void>;
      act(() => {
        attempt = result.current.executePrint(0, () => {}, {
          directPrint: true,
          printerName: 'Canon Pro-1000',
        });
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
      });
      expect(mockPrintDirect).toHaveBeenCalledTimes(1);
      expect(mockPollJobStatus).not.toHaveBeenCalled();

      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
        await attempt;
      });

      expect(mockPollJobStatus).toHaveBeenCalledWith('Canon Pro-1000', 88);
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps monitoring a recoverable paper-out state until completion', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    try {
      mockPrintDirect.mockResolvedValueOnce({
        success: true,
        jobId: 99,
        status: 'Spooling',
        error: '',
      } as Awaited<ReturnType<typeof PrintDirect>>);
      mockPollJobStatus.mockResolvedValueOnce({
        success: false,
        jobId: 99,
        status: 'Out of Paper',
        code: 'OUT_OF_PAPER',
        terminal: false,
        error: 'نفد الورق من الدرج الخلفي',
      } as Awaited<ReturnType<typeof PollJobStatus>>);

      const { result } = renderHook(() => usePrintExport(makeContext({ printColorSpace: 'sRGB' })));
      const onDone = vi.fn();
      let attempt!: Promise<void>;
      act(() => {
        attempt = result.current.executePrint(0, onDone, { printerName: 'Canon Pro-1000' });
      });
      await act(async () => vi.advanceTimersByTimeAsync(1600));
      expect(mockToastWarning).toHaveBeenCalledWith(
        expect.stringContaining('نفد الورق من الدرج الخلفي'),
      );
      expect(mockToastError).not.toHaveBeenCalled();
      expect(onDone).not.toHaveBeenCalled();
      expect(result.current.isExporting).toBe(true);
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1600);
        await attempt;
      });
      expect(mockPollJobStatus).toHaveBeenCalledTimes(2);
      expect(onDone).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reports an unknown result instead of retrying when the submitted print reply is lost', async () => {
    mockPrintDirect.mockRejectedValueOnce(new Error('RPC connection closed unexpectedly'));
    const onDone = vi.fn();

    await runPrint(makeContext({ printColorSpace: 'sRGB' }), onDone, {
      printerName: 'HP LaserJet',
    });

    expect(mockToastWarning).toHaveBeenCalledWith(
      expect.stringContaining('تعذر تأكيد نتيجة إرسال المهمة'),
    );
    expect(mockToastError).not.toHaveBeenCalled();
    expect(mockExportPrintSheet).toHaveBeenCalledTimes(1);
    expect(mockPrintDirect).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('keeps monitoring the raw submission after the 30-second notice', async () => {
    vi.useFakeTimers();
    const reply = deferred<Awaited<ReturnType<typeof PrintDirect>>>();
    mockPrintDirect.mockReturnValueOnce(reply.promise as ReturnType<typeof PrintDirect>);
    const onDone = vi.fn();
    const { result } = renderHook(() => usePrintExport(makeContext({ printColorSpace: 'sRGB' })));
    let attempt!: Promise<void>;
    act(() => {
      attempt = result.current.executePrint(0, onDone, { printerName: 'HP LaserJet' });
    });
    await act(async () => vi.advanceTimersByTimeAsync(30_100));
    expect(mockToastWarning).toHaveBeenCalledWith(
      expect.stringContaining('تأخرت الطباعة المباشرة عن المهلة'),
    );
    expect(onDone).not.toHaveBeenCalled();
    expect(result.current.isExporting).toBe(true);
    await act(async () => {
      reply.resolve({ success: true, jobId: 73 } as Awaited<ReturnType<typeof PrintDirect>>);
      await vi.advanceTimersByTimeAsync(1700);
      await attempt;
    });
    expect(mockPollJobStatus).toHaveBeenCalledWith('HP LaserJet', 73);
    expect(onDone).toHaveBeenCalledTimes(1);
    expect(mockPrintNative).not.toHaveBeenCalled();
  });

  it('يمرر مصفوفة عناصر فارغة إذا كانت الخانات فارغة في وضع الكولاج', async () => {
    await runPrint(makeContext({ slots: [] }));

    expect(mockExportPrintSheet).toHaveBeenCalledWith(
      expect.objectContaining({
        items: [],
      }),
    );
  });

  it('pins the default queue before preflight and submission', async () => {
    await runPrint(makeContext({ printColorSpace: 'sRGB' }), () => {}, {
      directPrint: true,
      printerName: '',
    });

    expect(GetDefaultPrinterName).toHaveBeenCalledTimes(1);
    expect(mockResolvePrinterPlan).toHaveBeenCalledWith(
      expect.objectContaining({ printerName: 'Default Printer' }),
    );
    expect(mockPrintDirect).toHaveBeenCalledWith(
      expect.objectContaining({ printerName: 'Default Printer' }),
    );
  });

  it('يعرض اسم الطابعة المخصصة ورقم المهمة بدقة في إشعار النجاح', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    try {
      mockPrintDirect.mockResolvedValueOnce({
        success: true,
        jobId: 105,
        status: 'Spooling',
        error: '',
      } as Awaited<ReturnType<typeof PrintDirect>>);

      const { result } = renderHook(() => usePrintExport(makeContext({ printColorSpace: 'sRGB' })));
      let attempt!: Promise<void>;
      act(() => {
        attempt = result.current.executePrint(0, () => {}, {
          directPrint: true,
          printerName: 'Epson Stylus Pro 4900',
        });
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
        await vi.advanceTimersByTimeAsync(1600);
        await attempt;
      });

      expect(mockToastSuccess).toHaveBeenCalledWith(expect.stringContaining('المهمة #105'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('يتجاهل استدعاء PollJobStatus إذا أعادت الطباعة المباشرة jobId صفرياً أو غير معرف', async () => {
    mockPrintDirect.mockResolvedValueOnce({
      success: true,
      jobId: 0,
      status: 'Printed',
      error: '',
    } as Awaited<ReturnType<typeof PrintDirect>>);

    await runPrint(makeContext({ printColorSpace: 'sRGB' }), () => {}, {
      directPrint: true,
      printerName: 'Brother HL-L2350DW',
    });

    expect(mockPollJobStatus).not.toHaveBeenCalled();
  });

  it('يحظر تماماً استدعاء PrintDirect عند اختيار فضاء ألوان CMYK ويُعلن نجاح تصدير ملف المطبعة', async () => {
    await runPrint(makeContext({ printColorSpace: 'CMYK' }), () => {}, {
      printerName: 'Epson L8050',
    });

    // يجب ألا يُستدعى PrintDirect أبداً لأن GDI يدعم RGB فقط ومخرج CMYK هو TIFF
    expect(mockPrintDirect).not.toHaveBeenCalled();
    expect(mockExportPrintSheet).toHaveBeenCalledWith(
      expect.objectContaining({
        colorSpace: 'CMYK',
        exportFormat: 'tiff',
      }),
    );
    expect(mockToastSuccess).toHaveBeenCalledWith(
      expect.stringContaining('تم تصدير ورقة الطباعة للمطبعة (TIFF CMYK)'),
    );
  });

  it('يمرر بدقة معلمات borderless و paperId إلى PrintDirect عند طلب طباعة بدون حواف', async () => {
    await runPrint(makeContext({ printColorSpace: 'sRGB' }), () => {}, {
      directPrint: true,
      printerName: 'Canon Pro-1000',
      borderless: true,
      paperId: 43,
      formName: 'Postcard (Borderless)',
    });

    expect(mockPrintDirect).toHaveBeenCalledWith(
      expect.objectContaining({
        printerName: 'Canon Pro-1000',
        borderless: true,
        paperId: 43,
        formName: 'Postcard (Borderless)',
      }),
    );
  });

  it('يتعامل بدقة مع أخطاء طابور الطباعة الميدانية (انحشار الورق وحالة عدم الاتصال)', async () => {
    vi.useFakeTimers({
      toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
    });
    try {
      mockPrintDirect.mockResolvedValueOnce({
        success: true,
        jobId: 101,
        status: 'Spooling',
        error: '',
      } as Awaited<ReturnType<typeof PrintDirect>>);
      mockPollJobStatus.mockResolvedValueOnce({
        success: false,
        jobId: 101,
        status: 'Error',
        code: 'JOB_ERROR',
        terminal: true,
        error: 'انحشار في مسار الورق (Paper Jam)',
      } as Awaited<ReturnType<typeof PollJobStatus>>);

      const { result } = renderHook(() => usePrintExport(makeContext({ printColorSpace: 'sRGB' })));
      let attempt!: Promise<void>;
      act(() => {
        attempt = result.current.executePrint(0, () => {}, {
          directPrint: true,
          printerName: 'DNP DS-RX1',
        });
      });

      await act(async () => {
        await vi.advanceTimersByTimeAsync(20);
        await vi.advanceTimersByTimeAsync(1600);
        await attempt;
      });

      expect(mockToastError).toHaveBeenCalledWith(
        expect.stringContaining('تعذرت مهمة الطباعة #101: انحشار في مسار الورق (Paper Jam)'),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['capture', 'upload'] as const)(
    'does not submit a single-mode print cancelled during %s',
    async (phase) => {
      const capture = deferred<Blob | null>();
      const upload = deferred<string>();
      if (phase === 'capture') vi.mocked(captureStageBlob).mockReturnValueOnce(capture.promise);
      else vi.mocked(uploadPrintImage).mockReturnValueOnce(upload.promise);
      const onDone = vi.fn();
      const { result } = renderHook(() => usePrintExport(makeCaptureContext()));
      let attempt!: Promise<void>;
      act(() => {
        attempt = result.current.executePrint(0, onDone);
      });
      await waitFor(() =>
        expect(phase === 'capture' ? captureStageBlob : uploadPrintImage).toHaveBeenCalledTimes(1),
      );

      act(() => result.current.cancelExport());
      vi.mocked(SetTaskbarProgress).mockClear();
      await act(async () => {
        capture.resolve(new Blob(['cancelled capture']));
        upload.resolve('/local-image/cancelled-print.png');
        await attempt;
      });

      expect(mockExportPrintSheet).not.toHaveBeenCalled();
      expect(mockPrintDirect).not.toHaveBeenCalled();
      expect(onDone).not.toHaveBeenCalled();
      expect(mockToastSuccess).not.toHaveBeenCalled();
      expect(mockToastError).not.toHaveBeenCalled();
      expect(SetTaskbarProgress).not.toHaveBeenCalled();
      expect(result.current.isExporting).toBe(false);
    },
  );

  it.each(['resolve', 'reject'] as const)(
    'keeps the newer print owner when cancelled payload preparation later %s',
    async (completion) => {
      const oldCapture = deferred<Blob | null>();
      const newCapture = deferred<Blob | null>();
      vi.mocked(captureStageBlob)
        .mockReturnValueOnce(oldCapture.promise)
        .mockReturnValueOnce(newCapture.promise);
      const oldDone = vi.fn();
      const newDone = vi.fn();
      const { result } = renderHook(() => usePrintExport(makeCaptureContext()));
      let oldAttempt!: Promise<void>;
      let newAttempt!: Promise<void>;
      act(() => {
        oldAttempt = result.current.executePrint(0, oldDone);
      });
      await waitFor(() => expect(captureStageBlob).toHaveBeenCalledTimes(1));
      act(() => {
        result.current.cancelExport();
        newAttempt = result.current.executePrint(0, newDone, { directPrint: false });
      });
      await waitFor(() => expect(captureStageBlob).toHaveBeenCalledTimes(2));
      vi.mocked(SetTaskbarProgress).mockClear();

      try {
        await act(async () => {
          if (completion === 'resolve') oldCapture.resolve(new Blob(['old capture']));
          else oldCapture.reject(new Error('old capture failed'));
          await oldAttempt;
        });

        expect(mockExportPrintSheet).not.toHaveBeenCalled();
        expect(mockPrintDirect).not.toHaveBeenCalled();
        expect(mockToastError).not.toHaveBeenCalled();
        expect(oldDone).not.toHaveBeenCalled();
        expect(newDone).not.toHaveBeenCalled();
        expect(SetTaskbarProgress).not.toHaveBeenCalled();
        expect(result.current.isExporting).toBe(true);
      } finally {
        await act(async () => {
          newCapture.resolve(new Blob(['new capture']));
          await newAttempt;
        });
      }
      expect(mockExportPrintSheet).toHaveBeenCalledTimes(1);
      expect(newDone).toHaveBeenCalledTimes(1);
      expect(result.current.isExporting).toBe(false);
    },
  );

  it('invalidates single-mode preparation when the hook unmounts', async () => {
    const capture = deferred<Blob | null>();
    vi.mocked(captureStageBlob).mockReturnValueOnce(capture.promise);
    const onDone = vi.fn();
    const { result, unmount } = renderHook(() => usePrintExport(makeCaptureContext()));
    let attempt!: Promise<void>;
    act(() => {
      attempt = result.current.executePrint(0, onDone);
    });
    await waitFor(() => expect(captureStageBlob).toHaveBeenCalledTimes(1));
    unmount();
    vi.mocked(SetTaskbarProgress).mockClear();
    await act(async () => {
      capture.resolve(new Blob(['unmounted capture']));
      await attempt;
    });

    expect(mockExportPrintSheet).not.toHaveBeenCalled();
    expect(mockPrintDirect).not.toHaveBeenCalled();
    expect(SetTaskbarProgress).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
  });

  it('cancels the pending token and the late exact spool job on the originally resolved default', async () => {
    const reply = deferred<Awaited<ReturnType<typeof PrintDirect>>>();
    mockPrintDirect.mockReturnValueOnce(reply.promise as ReturnType<typeof PrintDirect>);
    vi.mocked(GetDefaultPrinterName).mockResolvedValueOnce('Original Queue');
    const onDone = vi.fn();
    const { result } = renderHook(() => usePrintExport(makeContext({ printColorSpace: 'sRGB' })));
    let attempt!: Promise<void>;
    act(() => {
      attempt = result.current.executePrint(0, onDone);
    });
    await waitFor(() => expect(mockPrintDirect).toHaveBeenCalledTimes(1));
    const submission = mockPrintDirect.mock.calls[0][0];
    expect(submission.printerName).toBe('Original Queue');
    expect(submission.jobId).toMatch(/^print-direct-/);
    expect(submission.jobId).not.toBe(mockExportPrintSheet.mock.calls[0][0].jobId);
    vi.mocked(GetDefaultPrinterName).mockResolvedValueOnce('New Default');
    await act(async () => {
      result.current.cancelExport();
      await attempt;
    });
    expect(CancelPrintJob).toHaveBeenCalledExactlyOnceWith(submission.jobId);
    expect(CancelSpoolJob).not.toHaveBeenCalled();
    await act(async () => {
      reply.resolve({ success: true, jobId: 101 } as Awaited<ReturnType<typeof PrintDirect>>);
    });
    expect(CancelSpoolJob).toHaveBeenCalledExactlyOnceWith('Original Queue', 101);
    expect(GetDefaultPrinterName).toHaveBeenCalledTimes(1);
    expect(mockPollJobStatus).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();
    expect(mockToastSuccess).not.toHaveBeenCalled();
    vi.mocked(GetDefaultPrinterName).mockReset().mockResolvedValue('Default Printer');
  });

  it('cancels a known spool ID on its pinned queue without reissuing token cancellation', async () => {
    vi.useFakeTimers();
    mockPrintDirect.mockResolvedValueOnce({ success: true, jobId: 51 } as Awaited<
      ReturnType<typeof PrintDirect>
    >);
    mockPollJobStatus.mockResolvedValueOnce({ success: false, code: 'PRINTER_OFFLINE' } as Awaited<
      ReturnType<typeof PollJobStatus>
    >);
    const onDone = vi.fn();
    const { result } = renderHook(() => usePrintExport(makeContext()));
    let attempt!: Promise<void>;
    act(() => {
      attempt = result.current.executePrint(0, onDone);
    });
    await act(async () => vi.advanceTimersByTimeAsync(1600));
    expect(mockPollJobStatus).toHaveBeenCalledExactlyOnceWith('Default Printer', 51);
    await act(async () => {
      result.current.cancelExport();
      await attempt;
      await vi.advanceTimersByTimeAsync(1600);
    });
    expect(CancelSpoolJob).toHaveBeenCalledExactlyOnceWith('Default Printer', 51);
    expect(CancelPrintJob).not.toHaveBeenCalled();
    expect(mockPollJobStatus).toHaveBeenCalledTimes(1);
    expect(onDone).not.toHaveBeenCalled();
  });

  it.each(['JOB_NOT_FOUND', 'UNKNOWN_TERMINAL', 'JOB_RETAINED', 'JOB_SENT'])(
    'reports %s without treating it as completion',
    async (code) => {
      vi.useFakeTimers({
        toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
      });
      const onDone = vi.fn();
      try {
        mockPrintDirect.mockReset();
        mockPrintDirect.mockResolvedValueOnce({
          success: true,
          jobId: 202,
          status: 'Spooling',
          error: '',
        } as Awaited<ReturnType<typeof PrintDirect>>);
        mockPollJobStatus.mockReset();
        mockPollJobStatus.mockResolvedValueOnce({
          success: code !== 'JOB_NOT_FOUND',
          jobId: 202,
          status: 'Unknown',
          code,
          terminal: true,
          error: 'job left queue',
        } as Awaited<ReturnType<typeof PollJobStatus>>);

        const { result } = renderHook(() =>
          usePrintExport(makeContext({ printColorSpace: 'sRGB' })),
        );
        let attempt!: Promise<void>;
        act(() => {
          attempt = result.current.executePrint(0, onDone, {
            directPrint: true,
            printerName: 'Epson L805',
          });
        });

        await act(async () => {
          await vi.advanceTimersByTimeAsync(20);
          await vi.advanceTimersByTimeAsync(1600);
          await attempt;
        });

        expect(mockToastError).not.toHaveBeenCalled();
        expect(mockToastSuccess).not.toHaveBeenCalled();
        expect(mockToastWarning).toHaveBeenCalledWith(
          expect.stringContaining('تعذر تأكيد اكتمال المهمة #202'),
        );
        expect(onDone).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it('في الوضع الحر: صورة تالفة غير مقروءة توقف الطباعة فوراً قبل رفع أي ملصق مُرقّى', async () => {
    const batchSpy = vi.spyOn(imageDimensions, 'resolveBatchImageDimensions').mockResolvedValueOnce(
      new Map([
        // الصورة الأولى '/local-image/broken.png' غائبة (فشل فك الترميز)
        ['/local-image/sticker.png', { width: 120, height: 120 }],
      ]),
    );

    try {
      await runPrint(
        makeContext({
          mode: 'single',
          slots: [],
          elements: [
            {
              id: 'broken-photo',
              type: 'image',
              imageSrc: '/local-image/broken.png',
              x: 0.1,
              y: 0.1,
              width: 0.4,
              height: 0.4,
              rotation: 0,
              opacity: 1,
              zIndex: 1,
              visible: true,
            },
            {
              id: 'low-dpi-sticker',
              type: 'image',
              imageSrc: '/local-image/sticker.png',
              x: 0.5,
              y: 0.5,
              width: 0.4,
              height: 0.4,
              rotation: 0,
              opacity: 1,
              zIndex: 2,
              visible: true,
              stickerSource: {
                templateId: 'seal-01',
                svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100"/></svg>',
                params: {
                  fields: {},
                  primaryColor: '#1e293b',
                  secondaryColor: '#f59e0b',
                  backgroundColor: '#ffffff',
                  isTransparent: false,
                  fontFamily: 'Cairo',
                },
              },
            },
          ],
        }),
      );

      expect(mockToastError).toHaveBeenCalledWith(
        expect.stringContaining('عنصر صورة غير قابل للقراءة'),
      );
      // لا يجوز استدعاء uploadPrintImage أو ExportPrintSheet عندما يفشل الفحص المبدئي
      expect(uploadPrintImage).not.toHaveBeenCalled();
      expect(mockExportPrintSheet).not.toHaveBeenCalled();
    } finally {
      batchSpy.mockRestore();
    }
  });

  it('في وضع الكولاج: يعيد استخدام أبعاد الصور المفكوكة في preflight دون استدعاء resolveImageDimensions مجدداً', async () => {
    const resolveSpy = vi.spyOn(imageDimensions, 'resolveImageDimensions');
    try {
      FakeImage.decodedWidth = 1000;
      FakeImage.decodedHeight = 800;

      await runPrint(makeContext());

      expect(mockExportPrintSheet).toHaveBeenCalledTimes(1);
      const sentItem = mockExportPrintSheet.mock.calls[0][0].items[0];
      expect(sentItem.cropW).toBeGreaterThan(0);
      expect(sentItem.cropH).toBeGreaterThan(0);
      expect(resolveSpy).not.toHaveBeenCalled();
    } finally {
      resolveSpy.mockRestore();
    }
  });

  it('عند طلب exportFormat: pdf يمرّر صيغة pdf ويحفظ الملف عبر downloadBlob دون PrintDirect', async () => {
    const downloadSpy = vi.spyOn(exportProject, 'downloadBlob').mockResolvedValue('success');
    const onDone = vi.fn();
    mockExportPrintSheet.mockResolvedValueOnce({
      success: true,
      filePath: 'C:/Exports/print_sheet_99.pdf',
      htmlDoc: '',
    });

    try {
      await runPrint(makeContext(), onDone, { directPrint: false, exportFormat: 'pdf' });

      expect(mockExportPrintSheet).toHaveBeenCalledWith(
        expect.objectContaining({
          exportFormat: 'pdf',
          colorSpace: 'sRGB',
          showCutLines: true,
        }),
      );
      expect(mockPrintDirect).not.toHaveBeenCalled();
      expect(downloadSpy).toHaveBeenCalledWith(
        expect.any(Blob),
        expect.stringMatching(/\.pdf$/),
        undefined,
        undefined,
        'print_sheet_99.pdf',
        expect.any(AbortSignal),
      );
      expect(mockToastSuccess).toHaveBeenCalledWith('تم حفظ ورقة الطباعة بصيغة PDF بنجاح');
      expect(onDone).toHaveBeenCalledTimes(1);
    } finally {
      downloadSpy.mockRestore();
    }
  });
});
