import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CropDialog } from '../src/components/editor/dialogs/crop-dialog';
import { TooltipProvider } from '../src/components/ui/tooltip';
import {
  computeCropOutputMetrics,
  invertAspectRatio,
  isAspectRatioClose,
  normalizeQuarterRotation,
} from '../src/lib/canvas/crop-math';
import { captureSlotCrop } from '../src/lib/canvas/image-crop-commit';
import { useEditorStore } from '../src/lib/editor-store';
import { uploadCanvasBlob } from '../src/lib/io/media-upload';

import type { UploadMediaResult } from '../src/lib/io/media-upload';
import type { CanvasSlot } from '../src/lib/store/types';

vi.mock('../src/lib/io/media-upload', () => ({ uploadCanvasBlob: vi.fn() }));
vi.mock('../src/lib/wails-env', () => ({ wailsIsDesktop: () => true }));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

const cropperMocks = {
  setAspectRatio: vi.fn(),
  rotateTo: vi.fn(),
  scaleX: vi.fn(),
  scaleY: vi.fn(),
  zoom: vi.fn(),
  reset: vi.fn(),
};

let latestCropCallback:
  ((event: CustomEvent<{ width: number; height: number }>) => void) | undefined;

vi.mock('react-cropper', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return {
    Cropper: forwardRef(function MockCropper(
      props: {
        crop?: (event: CustomEvent<{ width: number; height: number }>) => void;
      },
      ref,
    ) {
      latestCropCallback = props.crop;
      useImperativeHandle(ref, () => ({
        cropper: {
          ...cropperMocks,
          getCroppedCanvas: () => {
            const canvas = document.createElement('canvas');
            canvas.width = 413;
            canvas.height = 531;
            return canvas;
          },
        },
      }));
      return <div data-testid="mock-cropper-canvas" />;
    }),
  };
});

describe('crop-math — الحسابات الهندسية وقياسات المخرج', () => {
  it('تطبّع زوايا الدوران الربعية الموجبة والسالبة ضمن {0, 90, 180, 270}', () => {
    expect(normalizeQuarterRotation(0)).toBe(0);
    expect(normalizeQuarterRotation(90)).toBe(90);
    expect(normalizeQuarterRotation(360)).toBe(0);
    expect(normalizeQuarterRotation(-90)).toBe(270);
    expect(normalizeQuarterRotation(-180)).toBe(180);
    expect(normalizeQuarterRotation(450)).toBe(90);
  });

  it('تعكس نسبة الأبعاد وتتحقق من التطابق ضمن التسامح الرقمي', () => {
    expect(invertAspectRatio(35 / 45)).toBeCloseTo(45 / 35, 6);
    expect(invertAspectRatio(undefined)).toBeUndefined();
    expect(invertAspectRatio(0)).toBeUndefined();

    expect(isAspectRatioClose(undefined, undefined)).toBe(true);
    expect(isAspectRatioClose(35 / 45, 7 / 9)).toBe(true);
    expect(isAspectRatioClose(3 / 4, 4 / 3)).toBe(false);
  });

  it('تحسب أبعاد البكسل والمليمتر والدقة الفعلية وتحذير الدقة المنخفضة', () => {
    // 413×531 بكسل على مقاس 35×45 مم تعطي ~300 DPI دون تحذير
    const crisp = computeCropOutputMetrics(413, 531, 300, { wMM: 35, hMM: 45 });
    expect(crisp).not.toBeNull();
    expect(crisp!.widthPx).toBe(413);
    expect(crisp!.heightPx).toBe(531);
    expect(crisp!.widthMm).toBeCloseTo(35, 0);
    expect(crisp!.heightMm).toBeCloseTo(45, 0);
    expect(crisp!.effectivePrintDpi).toBeGreaterThanOrEqual(299);
    expect(crisp!.isLowResolution).toBe(false);

    // 140×180 بكسل على مقاس 35×45 مم (~102 DPI) تُعلم كدقة منخفضة للطباعة
    const lowPhysical = computeCropOutputMetrics(140, 180, 300, { wMM: 35, hMM: 45 });
    expect(lowPhysical!.effectivePrintDpi).toBeLessThan(150);
    expect(lowPhysical!.isLowResolution).toBe(true);

    // بدون مقاس ملموس محدد: أقل من 300 بكسل يُعلَم كدقة منخفضة
    expect(computeCropOutputMetrics(250, 400, 300)!.isLowResolution).toBe(true);
    expect(computeCropOutputMetrics(400, 400, 300)!.isLowResolution).toBe(false);
    expect(computeCropOutputMetrics(0, 100, 300)).toBeNull();
  });
});

describe('CropDialog — أدوات التحويل والمقاسات والاختصارات وتكامل الخلية', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    latestCropCallback = undefined;
    useEditorStore.getState().reset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('يدعم التدوير بالاتجاهين والقلب الأفقي والعمودي وشبكة التثليث وعكس الاتجاه ومقاسات الهوية', () => {
    render(
      <TooltipProvider>
        <CropDialog
          open
          onOpenChange={vi.fn()}
          imageSrc="/local-image/photo.png"
          onCropSave={vi.fn()}
        />
      </TooltipProvider>,
    );

    // التدوير +90° ثم -90°
    fireEvent.click(screen.getByRole('button', { name: 'تدوير 90°' }));
    expect(cropperMocks.rotateTo).toHaveBeenLastCalledWith(90);
    fireEvent.click(screen.getByRole('button', { name: 'تدوير -90°' }));
    expect(cropperMocks.rotateTo).toHaveBeenLastCalledWith(0);

    // القلب الأفقي والعمودي وتبديل حالة aria-pressed
    const flipHBtn = screen.getByRole('button', { name: 'قلب أفقي' });
    fireEvent.click(flipHBtn);
    expect(cropperMocks.scaleX).toHaveBeenLastCalledWith(-1);
    expect(flipHBtn).toHaveAttribute('aria-pressed', 'true');

    const flipVBtn = screen.getByRole('button', { name: 'قلب عمودي' });
    fireEvent.click(flipVBtn);
    expect(cropperMocks.scaleY).toHaveBeenLastCalledWith(-1);
    expect(flipVBtn).toHaveAttribute('aria-pressed', 'true');

    // شبكة التثليث
    const gridBtn = screen.getByRole('button', { name: 'شبكة التثليث' });
    expect(gridBtn).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(gridBtn);
    expect(gridBtn).toHaveAttribute('aria-pressed', 'false');

    // اختيار مقاس بطاقة وطنية / جواز (35×45) ثم عكس الاتجاه إلى (45×35)
    fireEvent.click(screen.getByRole('button', { name: /بطاقة وطنية \/ جواز/ }));
    expect(cropperMocks.setAspectRatio).toHaveBeenLastCalledWith(35 / 45);

    fireEvent.click(screen.getByRole('button', { name: 'عكس الاتجاه' }));
    expect(cropperMocks.setAspectRatio.mock.calls.at(-1)?.[0]).toBeCloseTo(45 / 35, 6);

    // مقاس هوية أحوال (32×40)
    fireEvent.click(screen.getByRole('button', { name: /هوية أحوال/ }));
    expect(cropperMocks.setAspectRatio).toHaveBeenLastCalledWith(32 / 40);
  });

  it('يعرض قراءة الأبعاد الحية وتحذير الدقة المنخفضة ويدعم اختصارات لوحة المفاتيح', async () => {
    const uploadPromise = Promise.resolve<UploadMediaResult>({
      imageSrc: '/local-image/cropped-ok.png',
    });
    vi.mocked(uploadCanvasBlob).mockReturnValueOnce(uploadPromise);
    const onCropSave = vi.fn().mockReturnValue(true);

    render(
      <TooltipProvider>
        <CropDialog
          open
          onOpenChange={vi.fn()}
          imageSrc="/local-image/photo.png"
          targetAspect={35 / 45}
          targetAspectLabel="أبعاد الخلية (35×45 مم)"
          targetPhysicalMm={{ wMM: 35, hMM: 45 }}
          onCropSave={onCropSave}
        />
      </TooltipProvider>,
    );

    expect(screen.getByRole('button', { name: 'أبعاد الخلية (35×45 مم)' })).toBeInTheDocument();

    // محاكاة حدث قص صغير يكشف تحذير الدقة المنخفضة
    act(() => {
      latestCropCallback?.({ detail: { width: 120, height: 154 } } as CustomEvent<{
        width: number;
        height: number;
      }>);
    });
    expect(screen.getByText('120 × 154 px')).toBeInTheDocument();
    expect(screen.getByText('دقة منخفضة للطباعة')).toBeInTheDocument();

    // محاكاة قص عالي الدقة
    act(() => {
      latestCropCallback?.({ detail: { width: 413, height: 531 } } as CustomEvent<{
        width: number;
        height: number;
      }>);
    });
    expect(screen.getByText('413 × 531 px')).toBeInTheDocument();
    expect(screen.queryByText('دقة منخفضة للطباعة')).not.toBeInTheDocument();

    // اختصارات المفاتيح
    fireEvent.keyDown(window, { key: 'r' });
    expect(cropperMocks.rotateTo).toHaveBeenLastCalledWith(90);
    fireEvent.keyDown(window, { key: 'R', shiftKey: true });
    expect(cropperMocks.rotateTo).toHaveBeenLastCalledWith(0);
    fireEvent.keyDown(window, { key: 'h' });
    expect(cropperMocks.scaleX).toHaveBeenLastCalledWith(-1);
    fireEvent.keyDown(window, { key: 'v' });
    expect(cropperMocks.scaleY).toHaveBeenLastCalledWith(-1);
    fireEvent.keyDown(window, { key: 'g' });
    expect(screen.getByRole('button', { name: 'شبكة التثليث' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    fireEvent.keyDown(window, { key: '0' });
    expect(cropperMocks.reset).toHaveBeenCalled();

    // تطبيق القص عبر Enter
    await act(async () => {
      fireEvent.keyDown(window, { key: 'Enter' });
      await uploadPromise;
    });
    await waitFor(() =>
      expect(onCropSave).toHaveBeenCalledWith(
        '/local-image/cropped-ok.png',
        { width: 413, height: 531 },
        expect.any(Function),
      ),
    );
  });

  it('يلتقط captureSlotCrop نسبة أبعاد الخلية ومقاسها الفعلي بالمليمتر في الكولاج', () => {
    const slot: CanvasSlot = {
      id: 'slot-1',
      cellIndex: 0,
      x: 0,
      y: 0,
      w: 0.5,
      h: 0.25,
      imageSrc: '/local-image/slot.png',
    };
    useEditorStore.setState({
      mode: 'collage',
      canvasWidth: 2400,
      canvasHeight: 3000,
      collageMargin: 0,
      collageGap: 0,
      slots: [slot],
    });

    const target = captureSlotCrop('slot-1');
    expect(target).not.toBeNull();
    // عرض الخلية 1200px وارتفاعها 750px -> نسبة 1.6
    expect(target!.targetAspect).toBeCloseTo(1200 / 750, 4);
    expect(target!.targetPhysicalMm).toBeDefined();
    expect(target!.targetAspectLabel).toContain('أبعاد الخلية');
  });
});
