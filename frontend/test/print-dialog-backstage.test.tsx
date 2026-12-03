import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { PrintDialog } from '../src/components/editor/dialogs/print-dialog';
import { TooltipProvider } from '../src/components/ui/tooltip';
import { useEditorStore } from '../src/lib/editor-store';

const capture = vi.hoisted(() => ({ stage: null as unknown, blob: vi.fn() }));
vi.mock('@/lib/canvas/stage-context', () => ({ useStageRef: () => stageRef }));
const stageRef = {
  get current() {
    return capture.stage;
  },
};
vi.mock('@/lib/canvas/konva-export-utils', () => ({
  captureStageBlob: (...args: unknown[]) => capture.blob(...args),
}));

vi.mock('../wailsjs/go/handlers/PrintHandler', () => ({
  ExportPrintSheet: vi.fn(() => Promise.resolve({ success: true, filePath: 'mock.png' })),
  PrintNative: vi.fn(() => Promise.resolve({ success: true })),
  GetPrinters: vi.fn(() =>
    Promise.resolve({
      success: true,
      printers: [
        { name: 'EPSON L805 Series', isDefault: true },
        { name: 'Brother DCP-T520W', isDefault: false },
      ],
    }),
  ),
  OpenPrinterPreferences: vi.fn(() => Promise.resolve({ success: true })),
  GetSupportedPapers: vi.fn(() => Promise.resolve({ success: true, papers: [] })),
}));

vi.mock('../wailsjs/go/main/App', () => ({
  SetTaskbarProgress: vi.fn(() => Promise.resolve()),
}));

// هوية الربطات المولدة الفعلية التي يستوردها محرك التصدير (use-print-export):
// printhandler من bindings مباشرةً، و SetTaskbarProgress/LogFrontendError من app —
// بلا هذا الاعتراض تنفَّذ الربطات الحقيقية وتحاول fetch إلى خادم Wails (ECONNREFUSED).
vi.mock('@bindings/grido/internal/handlers/printhandler', () => ({
  ExportPrintSheet: vi.fn(() => Promise.resolve({ success: true, filePath: 'mock.png' })),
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
      paperWidthMM: 101.6,
      paperHeightMM: 152.4,
      scale: 1,
      fallbackReason: '',
    }),
  ),
  GetPrinters: vi.fn(() => Promise.resolve({ success: true, printers: [] })),
  GetDefaultPrinterName: vi.fn(() => Promise.resolve('EPSON L805 Series')),
  OpenPrinterPreferences: vi.fn(() => Promise.resolve({ success: true })),
  // 🛑 عقد الإلغاء الجديد (C4) — يُستدعى من cancelExport في use-print-export
  CancelActivePrintJobs: vi.fn(() => Promise.resolve(undefined)),
  CancelPrintJob: vi.fn(() => Promise.resolve(undefined)),
  CancelSpoolJob: vi.fn(() => Promise.resolve(undefined)),
}));

vi.mock('@bindings/grido/app', () => ({
  SetTaskbarProgress: vi.fn(() => Promise.resolve()),
  LogFrontendError: vi.fn(() => Promise.resolve()),
  SaveImageFromBase64: vi.fn(() => Promise.resolve('success')),
}));

describe('PrintDialog Backstage View Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    capture.stage = null;
    capture.blob.mockResolvedValue(new Blob(['preview']));
    if (typeof URL.createObjectURL !== 'function') {
      Object.defineProperty(URL, 'createObjectURL', {
        configurable: true,
        writable: true,
        value: vi.fn(),
      });
    }
    if (typeof URL.revokeObjectURL !== 'function') {
      Object.defineProperty(URL, 'revokeObjectURL', {
        configurable: true,
        writable: true,
        value: vi.fn(),
      });
    }
    act(() => {
      useEditorStore.getState().reset();
      useEditorStore.getState().setMode('single');
    });
  });

  const renderWithProviders = (ui: React.ReactElement) => {
    return render(<TooltipProvider>{ui}</TooltipProvider>);
  };

  it.each(['single', 'collage'] as const)(
    'restores %s selection on close after StrictMode effect replay',
    (mode) => {
      act(() =>
        useEditorStore.setState({
          mode,
          selectedId: 'selected',
          selectedIds: ['selected'],
          elements: [
            {
              id: 'selected',
              type: 'image',
              imageSrc: 'photo.png',
              x: 0,
              y: 0,
              width: 1,
              height: 1,
              rotation: 0,
              opacity: 1,
              zIndex: 1,
            },
          ],
          slots: [{ id: 'selected', cellIndex: 0, x: 0, y: 0, w: 1, h: 1 }],
        }),
      );
      const view = renderWithProviders(
        <React.StrictMode>
          <PrintDialog open={true} onOpenChange={() => {}} />
        </React.StrictMode>,
      );
      expect(useEditorStore.getState().selectedIds).toEqual([]);
      view.rerender(
        <TooltipProvider>
          <React.StrictMode>
            <PrintDialog open={false} onOpenChange={() => {}} />
          </React.StrictMode>
        </TooltipProvider>,
      );
      expect(useEditorStore.getState().selectedIds).toEqual(['selected']);
      view.unmount();
    },
  );

  it('keeps the captured preview URL stable through StrictMode and releases only owned URLs on mode change', async () => {
    capture.stage = { width: () => 1000 };
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:owned-preview');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    act(() =>
      useEditorStore.setState({
        elements: [
          {
            id: 'photo',
            type: 'image',
            imageSrc: 'blob:document-image',
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            rotation: 0,
            opacity: 1,
            zIndex: 1,
          },
        ],
      }),
    );
    const view = renderWithProviders(
      <React.StrictMode>
        <PrintDialog open={true} onOpenChange={() => {}} />
      </React.StrictMode>,
    );
    await waitFor(() =>
      expect(
        screen.getByTestId('print-preview-paper').querySelector('img')?.getAttribute('src'),
      ).toBe('blob:owned-preview'),
    );
    expect(revoke).not.toHaveBeenCalled();
    act(() => useEditorStore.getState().setMode('collage'));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:owned-preview'));
    expect(revoke).not.toHaveBeenCalledWith('blob:document-image');
    view.unmount();
    expect(revoke.mock.calls.filter(([url]) => url === 'blob:owned-preview')).toHaveLength(1);
    create.mockRestore();
    revoke.mockRestore();
  });

  it('does not revoke a document-owned blob URL used as preview fallback', async () => {
    capture.stage = { width: () => 1000 };
    capture.blob.mockRejectedValue(new Error('capture unavailable'));
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    act(() =>
      useEditorStore.setState({
        elements: [
          {
            id: 'photo',
            type: 'image',
            imageSrc: 'blob:document-image',
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            rotation: 0,
            opacity: 1,
            zIndex: 1,
          },
        ],
      }),
    );
    const view = renderWithProviders(<PrintDialog open={true} onOpenChange={() => {}} />);
    await waitFor(() =>
      expect(
        screen.getByTestId('print-preview-paper').querySelector('img')?.getAttribute('src'),
      ).toBe('blob:document-image'),
    );
    view.unmount();
    expect(revoke).not.toHaveBeenCalledWith('blob:document-image');
    revoke.mockRestore();
  });

  it('renders print preparation dialog and layout controls when open', () => {
    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    expect(screen.getByText('إعداد ومعاينة الطباعة')).toBeInTheDocument();
    expect(screen.getByText('معاينة الورقة المطبوعة')).toBeInTheDocument();
    expect(screen.getByText('الورقة والاتجاه')).toBeInTheDocument();
  });

  it('shows an empty-state message and one DPI value without claiming a 1:1 preview', () => {
    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);
    expect(screen.getByText('لا يوجد محتوى للطباعة')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'طباعة الورقة' })).toBeDisabled();
    expect(screen.getAllByText('300 DPI')).toHaveLength(1);
    expect(screen.queryByText('1:1')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('المعاينة مطابقة للورقة')).not.toBeInTheDocument();
  });

  it.each([
    { decoration: 'fill', bgColor: '#224466', collageStrokeWidth: 0 },
    { decoration: 'border', bgColor: undefined, collageStrokeWidth: 5 },
  ])('enables printing an imageless collage $decoration and previews it', (style) => {
    act(() => {
      useEditorStore.getState().setMode('collage');
      useEditorStore.setState({
        slots: [
          {
            id: 'decoration',
            cellIndex: 0,
            x: 0.1,
            y: 0.1,
            w: 0.5,
            h: 0.4,
            bgColor: style.bgColor,
          },
        ],
        collageStrokeWidth: style.collageStrokeWidth,
        collageStrokeColor: '#112233',
        collageRadius: 12,
      });
    });
    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    expect(screen.queryByText('لا يوجد محتوى للطباعة')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'طباعة الورقة' })).toBeEnabled();
    const paper = screen.getByTestId('print-preview-paper');
    expect(paper.querySelector('div.shadow-xs')).not.toBeNull();
    expect(paper.querySelector('img')).toBeNull();
  });

  it('keeps unstyled empty collage slots non-printable and hidden in preview', () => {
    act(() => {
      useEditorStore.getState().setMode('collage');
      useEditorStore.setState({
        slots: [{ id: 'empty', cellIndex: 0, x: 0, y: 0, w: 1, h: 1, bgColor: ' TRANSPARENT ' }],
        collageStrokeWidth: 3,
        collageStrokeColor: 'transparent',
      });
    });
    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    expect(screen.getByText('لا يوجد محتوى للطباعة')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'طباعة الورقة' })).toBeDisabled();
    expect(screen.getByTestId('print-preview-paper').querySelector('div.shadow-xs')).toBeNull();
  });

  it('fits both orientations and reconnects observation after reopening without changing print settings', async () => {
    const OriginalResizeObserver = globalThis.ResizeObserver;
    const observedViewports: Element[] = [];
    const disconnect = vi.fn();
    let notifyResize: ((width: number, height: number) => void) | undefined;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        private target?: Element;
        constructor(private callback: ResizeObserverCallback) {}
        observe(target: Element) {
          if (target.getAttribute('data-testid') !== 'print-preview-viewport') return;
          this.target = target;
          observedViewports.push(target);
          notifyResize = (width, height) =>
            this.callback(
              [{ target, contentRect: { width, height } } as ResizeObserverEntry],
              this as unknown as ResizeObserver,
            );
        }
        unobserve() {}
        disconnect() {
          if (this.target) disconnect(this.target);
        }
      },
    );
    try {
      act(() =>
        useEditorStore.getState().setPrintSettings({
          paperId: 'a4',
          paperWidthMM: 210,
          paperHeightMM: 297,
          orientation: 'portrait',
        }),
      );
      const view = renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);
      const firstViewport = screen.getByTestId('print-preview-viewport');
      expect(notifyResize).toBeDefined();
      act(() => notifyResize!(640, 480));
      const paper = screen.getByTestId('print-preview-paper');
      const scrollTo = vi.fn();
      Object.defineProperty(screen.getByTestId('print-preview-viewport'), 'scrollTo', {
        value: scrollTo,
      });
      expect(parseFloat(paper.style.height)).toBeCloseTo(416, 1);
      expect(parseFloat(paper.style.width) / parseFloat(paper.style.height)).toBeCloseTo(210 / 297);
      fireEvent.click(screen.getByRole('button', { name: 'اتجاه أفقي (عرضي)' }));
      expect(parseFloat(paper.style.width)).toBeCloseTo(576, 1);
      expect(parseFloat(paper.style.height)).toBeLessThanOrEqual(416);
      const settings = { ...useEditorStore.getState().printSettings };
      fireEvent.click(screen.getByRole('button', { name: 'تكبير المعاينة' }));
      expect(parseFloat(paper.style.width)).toBeCloseTo(576 * 1.1, 1);
      expect(useEditorStore.getState().printSettings).toEqual(settings);
      fireEvent.click(screen.getByRole('button', { name: 'ملاءمة' }));
      expect(parseFloat(paper.style.width)).toBeCloseTo(576, 1);
      expect(scrollTo).toHaveBeenCalledWith({ top: 0, left: 0 });
      view.rerender(
        <TooltipProvider>
          <PrintDialog open={false} onOpenChange={vi.fn()} />
        </TooltipProvider>,
      );
      await waitFor(() => expect(disconnect).toHaveBeenCalledWith(firstViewport));
      view.rerender(
        <TooltipProvider>
          <PrintDialog open={true} onOpenChange={vi.fn()} />
        </TooltipProvider>,
      );
      const nextViewport = await screen.findByTestId('print-preview-viewport');
      expect(nextViewport).not.toBe(firstViewport);
      expect(observedViewports).toContain(nextViewport);
      view.unmount();
      expect(disconnect).toHaveBeenCalledWith(nextViewport);
    } finally {
      vi.stubGlobal('ResizeObserver', OriginalResizeObserver);
    }
  });

  it('does not render redundant imposition controls in collage mode, keeping print backstage focused', () => {
    act(() => {
      useEditorStore.getState().setMode('collage');
      useEditorStore.getState().setCanvasSize(2970, 2100);
    });

    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    // حوار الطباعة نظيف وخالٍ من أدوات المونتاج والتكرار المكررة (المونتاج مكانه الكانفاس والكولاج)
    expect(screen.queryByText('المونتاج والتوزيع')).not.toBeInTheDocument();
    expect(screen.queryByText('نسخ/ورقة')).not.toBeInTheDocument();
    expect(screen.queryByText('المسافة (مم)')).not.toBeInTheDocument();
    expect(screen.queryByText('نمط التكرار')).not.toBeInTheDocument();
    expect(screen.queryByText('مونتاج تلقائي')).not.toBeInTheDocument();

    // عناصر التجهيز والإنهاء حاضرة بدقة
    expect(screen.getByText('الورقة والاتجاه')).toBeInTheDocument();
    expect(screen.getByText('خيارات الطباعة')).toBeInTheDocument();
  });

  it('automatically synchronizes paper orientation to landscape when canvas is landscape', async () => {
    act(() => {
      useEditorStore.getState().setCanvasSize(2970, 2100);
      useEditorStore.getState().setPrintSettings({ paperId: 'canvas', orientation: 'portrait' });
    });

    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    await waitFor(() => {
      expect(useEditorStore.getState().printSettings.orientation).toBe('landscape');
    });
  });

  it('allows toggling orientation between portrait and landscape', () => {
    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    const portraitBtn = screen.getByTitle('اتجاه رأسي (عمودي)');
    const landscapeBtn = screen.getByTitle('اتجاه أفقي (عرضي)');

    expect(portraitBtn).toBeInTheDocument();
    expect(landscapeBtn).toBeInTheDocument();

    act(() => {
      fireEvent.click(portraitBtn);
    });
    expect(useEditorStore.getState().printSettings.orientation).toBe('portrait');

    act(() => {
      fireEvent.click(landscapeBtn);
    });
    expect(useEditorStore.getState().printSettings.orientation).toBe('landscape');
  });

  it('renders print action button in footer with Enter key hint', () => {
    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    const printBtn = screen.getByText('طباعة الورقة');
    expect(printBtn).toBeInTheDocument();
    expect(printBtn.closest('button')).toHaveAttribute('aria-keyshortcuts', 'Enter');
  });

  it('renders finish and cut line controls cleanly without export format fallacies', () => {
    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    expect(screen.getByText('خيارات الطباعة')).toBeInTheDocument();
    expect(screen.getByText('طباعة بدون هوامش')).toBeInTheDocument();
    expect(screen.getByText('خطوط وعلامات القص')).toBeInTheDocument();
    // فضاء الألوان موجود الآن (sRGB/CMYK) — يحدد exportFormat تلقائياً (jpeg/tiff) فلا حاجة لاختيار صيغة منفصل
    expect(screen.getByText('فضاء الألوان')).toBeInTheDocument();
    expect(screen.queryByText('صيغة الإخراج')).not.toBeInTheDocument();
  });

  it('shows CMYK amber hint only when CMYK is selected', async () => {
    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    // افتراضياً sRGB بلا تحذير والزر يحمل نص طباعة الورقة
    expect(screen.queryByText(/سيُحفظ الملف TIFF/)).not.toBeInTheDocument();
    expect(screen.getByText('طباعة الورقة')).toBeInTheDocument();

    await act(async () => {
      useEditorStore.getState().setPrintSettings({ colorSpace: 'CMYK' });
    });

    await waitFor(() => {
      expect(screen.getByText(/سيُحفظ الملف TIFF بفصل أحبار/)).toBeInTheDocument();
      expect(screen.getByText('تصدير ملف المطبعة (TIFF)')).toBeInTheDocument();
    });
  });

  it('renders printer and paper preferences control and calls OpenPrinterPreferences', async () => {
    const { OpenPrinterPreferences } = await import('../wailsjs/go/handlers/PrintHandler');
    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    expect(screen.getByText('الطابعة')).toBeInTheDocument();
    const prefsBtn = screen.getByText('الخصائص');
    expect(prefsBtn).toBeInTheDocument();

    await waitFor(() => {
      expect(prefsBtn.closest('button')).not.toBeDisabled();
    });

    await act(async () => {
      fireEvent.click(prefsBtn);
    });

    expect(OpenPrinterPreferences).toHaveBeenCalledWith('EPSON L805 Series');
  });

  it('hides JPEG/PNG output format toggle when CMYK color space is selected', async () => {
    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'صيغة JPEG' })).toBeInTheDocument();

    await act(async () => {
      useEditorStore.getState().setPrintSettings({ colorSpace: 'CMYK' });
    });

    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'صيغة JPEG' })).not.toBeInTheDocument();
    });
  });

  it('matches bordered vs borderless driver paper based on effectiveMarginMM and filters invalid driver papers', async () => {
    const { GetSupportedPapers } = await import('../wailsjs/go/handlers/PrintHandler');
    const { PrintDirect } = await import('@bindings/grido/internal/handlers/printhandler');

    vi.mocked(GetSupportedPapers).mockResolvedValue({
      success: true,
      papers: [
        // ورقة تالفة (< 10مم) يجب أن يرشحها sanitizedDriverPapers
        { id: 99, name: 'Tiny Corrupt', widthMM: 5, heightMM: 5, isBorderless: false },
        // ورقة بدون حواف تأتي أولاً في مصفوفة الدرايفر
        { id: 43, name: '4x6 Borderless', widthMM: 101.6, heightMM: 152.4, isBorderless: true },
        // ورقة قياسية بهامش تأتي ثانياً
        { id: 44, name: '4x6 Standard', widthMM: 101.6, heightMM: 152.4, isBorderless: false },
      ],
    } as never);

    act(() => {
      useEditorStore.getState().setMode('collage');
      useEditorStore.setState({
        slots: [{ id: 's1', cellIndex: 0, x: 0, y: 0, w: 1, h: 1, bgColor: '#224466' }],
      });
      useEditorStore.getState().setPrintSettings({
        paperId: '4x6',
        paperWidthMM: 101.6,
        paperHeightMM: 152.4,
        orientation: 'portrait',
        marginMM: 5, // هامش مفعّل -> يجب أن يختار الورقة غير الـ borderless (id: 44)
      });
    });

    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    await waitFor(() => {
      expect(GetSupportedPapers).toHaveBeenCalledWith('EPSON L805 Series');
    });

    const printBtn = screen.getByRole('button', { name: 'طباعة الورقة' });
    await act(async () => {
      fireEvent.click(printBtn);
    });

    await waitFor(() => {
      expect(PrintDirect).toHaveBeenCalledWith(
        expect.objectContaining({
          paperId: 44,
          formName: '4x6 Standard',
          borderless: false,
        }),
      );
    });

    vi.mocked(PrintDirect).mockClear();

    // عند تصفير الهامش (بدون هوامش) يجب أن يختار الورقة الـ borderless (id: 43)
    await act(async () => {
      useEditorStore.getState().setPrintSettings({ marginMM: 0 });
    });

    await act(async () => {
      fireEvent.click(printBtn);
    });

    await waitFor(() => {
      expect(PrintDirect).toHaveBeenCalledWith(
        expect.objectContaining({
          paperId: 43,
          formName: '4x6 Borderless',
          borderless: true,
        }),
      );
    });
  });

  it('forwards active photo template DPI to ExportPrintSheet and renders cropmarks in preview', async () => {
    const { ExportPrintSheet } = await import('@bindings/grido/internal/handlers/printhandler');
    const { setCachedImageDimensions } = await import('@/lib/canvas/image-dimensions');
    capture.stage = { width: () => 945 };
    setCachedImageDimensions('/local-image/id.png', 945, 1417);

    act(() => {
      useEditorStore.getState().setTemplate({
        id: 'id-600dpi',
        name: 'High-Res ID · 40×60 mm',
        category: 'passport',
        width: 945,
        height: 1417,
        widthMM: 40,
        heightMM: 60,
        dpi: 600,
        background: '#FFFFFF',
        backgroundHint: 'White',
      });
      useEditorStore.setState({
        elements: [
          {
            id: 'el-1',
            type: 'image',
            imageSrc: '/local-image/id.png',
            x: 0,
            y: 0,
            width: 1,
            height: 1,
            rotation: 0,
            opacity: 1,
            zIndex: 1,
          },
        ],
      });
      useEditorStore.getState().setPrintSettings({
        paperId: 'a4',
        paperWidthMM: 210,
        paperHeightMM: 297,
        dpi: 300, // إعداد الورقة 300، لكن القالب الفعال 600 DPI
        showCutLines: true,
        cutLineStyle: 'cropmarks',
        copiesPerSheet: 2,
      });
    });

    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    // شريط الحالة يعرض 600 DPI من القالب، والمعاينة ترسم 8 أذرع لعلامات الزوايا (4 زوايا × ذراعين)
    expect(screen.getAllByText('600 DPI')).toHaveLength(1);
    const paper = screen.getByTestId('print-preview-paper');
    const cropArms = paper.querySelectorAll('.border-canvas-collage-cut');
    expect(cropArms.length).toBe(8);

    const printBtn = screen.getByRole('button', { name: 'طباعة الورقة' });
    await act(async () => {
      fireEvent.click(printBtn);
    });

    await waitFor(() => {
      expect(ExportPrintSheet).toHaveBeenCalledWith(
        expect.objectContaining({
          dpi: 600,
          cutLineStyle: 'cropmarks',
        }),
      );
    });
  });

  it('displays live printer plan warning before printing when driver adjusts scale or fallback', async () => {
    const { ResolvePrinterPlan } = await import('@bindings/grido/internal/handlers/printhandler');
    vi.mocked(ResolvePrinterPlan).mockResolvedValueOnce({
      success: true,
      code: 'FALLBACK',
      appliedFormName: 'A4 Standard',
      appliedPaperId: 9,
      paperWidthMM: 210,
      paperHeightMM: 297,
      printableWidthMM: 204,
      printableHeightMM: 291,
      scale: 0.94,
      fallbackReason: 'الطابعة لا تدعم الحواف الصفرية لهذا المقاس',
    } as never);

    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    const warning = await screen.findByTestId('printer-plan-warning');
    expect(warning).toHaveTextContent('ستعدّل الطابعة خطة الورقة قبل الطباعة');
    expect(warning).toHaveTextContent('A4 Standard');
    expect(warning).toHaveTextContent('94٪');
  });

  it('displays live printer plan rejection alert when driver rejects requested media', async () => {
    const { ResolvePrinterPlan } = await import('@bindings/grido/internal/handlers/printhandler');
    vi.mocked(ResolvePrinterPlan).mockResolvedValueOnce({
      success: false,
      code: 'CUSTOM_PAPER_REJECTED',
      error: 'الطابعة ترفض المقاس المخصص المطلوب',
    } as never);

    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    const alert = await screen.findByTestId('printer-plan-error');
    expect(alert).toHaveTextContent('رفضت الطابعة إعدادات الورقة الحالية');
    expect(alert).toHaveTextContent('الطابعة ترفض المقاس المخصص المطلوب');
  });

  it('shows active spool status bar and cancels exact spool job without closing dialog', async () => {
    const { PrintDirect, PollJobStatus, CancelSpoolJob } =
      await import('@bindings/grido/internal/handlers/printhandler');

    vi.mocked(PrintDirect).mockResolvedValueOnce({
      success: true,
      jobId: 77,
      status: 'Spooling',
      error: '',
    } as never);
    vi.mocked(PollJobStatus).mockResolvedValue({
      success: false,
      jobId: 77,
      status: 'OUT_OF_PAPER',
      code: 'OUT_OF_PAPER',
      terminal: false,
      error: 'نفد الورق في الدرج',
    } as never);

    act(() => {
      useEditorStore.getState().setMode('collage');
      useEditorStore.setState({
        slots: [{ id: 's1', cellIndex: 0, x: 0, y: 0, w: 1, h: 1, bgColor: '#224466' }],
      });
    });

    const onOpenChange = vi.fn();
    renderWithProviders(<PrintDialog open={true} onOpenChange={onOpenChange} />);

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'طباعة الورقة' })).toBeEnabled();
    });

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'طباعة الورقة' }));
    });

    const statusBar = await screen.findByTestId('print-job-status-bar');
    expect(statusBar).toHaveTextContent('المهمة #77');

    const cancelJobBtn = screen.getByRole('button', { name: 'إلغاء المهمة' });
    await act(async () => {
      fireEvent.click(cancelJobBtn);
    });

    expect(CancelSpoolJob).toHaveBeenCalledWith('EPSON L805 Series', 77);
    expect(onOpenChange).not.toHaveBeenCalledWith(false);
    expect(screen.queryByTestId('print-job-status-bar')).not.toBeInTheDocument();
  });

  it('shows Save PDF button in sRGB mode only and exports PDF without calling PrintDirect', async () => {
    const { ExportPrintSheet, PrintDirect } =
      await import('@bindings/grido/internal/handlers/printhandler');
    vi.mocked(ExportPrintSheet).mockResolvedValueOnce({
      success: true,
      filePath: 'C:/Exports/print_123.pdf',
      htmlDoc: '',
    } as never);

    act(() => {
      useEditorStore.getState().setMode('collage');
      useEditorStore.setState({
        slots: [{ id: 's1', cellIndex: 0, x: 0, y: 0, w: 1, h: 1, bgColor: '#224466' }],
      });
    });

    renderWithProviders(<PrintDialog open={true} onOpenChange={vi.fn()} />);

    const pdfBtn = screen.getByRole('button', { name: 'حفظ PDF' });
    expect(pdfBtn).toBeInTheDocument();

    await act(async () => {
      fireEvent.click(pdfBtn);
    });

    await waitFor(() => {
      expect(ExportPrintSheet).toHaveBeenCalledWith(
        expect.objectContaining({
          exportFormat: 'pdf',
          colorSpace: 'sRGB',
        }),
      );
    });
    expect(PrintDirect).not.toHaveBeenCalled();

    await act(async () => {
      useEditorStore.getState().setPrintSettings({ colorSpace: 'CMYK' });
    });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'حفظ PDF' })).not.toBeInTheDocument();
    });
  });
});
