import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { RefineBgDialog } from '../src/components/editor/dialogs/refine-bg-dialog';
import { SlotProperties } from '../src/components/editor/properties/slot-properties';
import { TooltipProvider } from '../src/components/ui/tooltip';
import {
  applyBrushSegment,
  applyMagicEraser,
  computeZoomAroundPoint,
  getRefineHistoryLimit,
  REFINE_MAX_SCALE,
  REFINE_MIN_SCALE,
  RefineHistoryStack,
  releaseRefineBgScratchBuffers,
} from '../src/lib/canvas/refine-bg-engine';
import { useEditorStore } from '../src/lib/editor-store';
import { uploadCanvasBlob } from '../src/lib/io/media-upload';

import type { PixelBuffer } from '../src/lib/canvas/refine-bg-engine';
import type { UploadMediaResult } from '../src/lib/io/media-upload';
import type { CanvasSlot } from '../src/lib/store/types';

vi.mock('../src/lib/io/media-upload', () => ({ uploadCanvasBlob: vi.fn() }));
vi.mock('../src/lib/wails-env', () => ({ wailsIsDesktop: () => true }));
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

function makeBuffer(
  width: number,
  height: number,
  fill: [number, number, number, number] = [0, 0, 0, 0],
): PixelBuffer {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const off = i * 4;
    data[off] = fill[0];
    data[off + 1] = fill[1];
    data[off + 2] = fill[2];
    data[off + 3] = fill[3];
  }
  return { width, height, data };
}

function setPixel(buf: PixelBuffer, x: number, y: number, rgba: [number, number, number, number]) {
  const off = (y * buf.width + x) * 4;
  buf.data[off] = rgba[0];
  buf.data[off + 1] = rgba[1];
  buf.data[off + 2] = rgba[2];
  buf.data[off + 3] = rgba[3];
}

function getPixel(buf: PixelBuffer, x: number, y: number): [number, number, number, number] {
  const off = (y * buf.width + x) * 4;
  return [buf.data[off], buf.data[off + 1], buf.data[off + 2], buf.data[off + 3]];
}

describe('refine-bg-engine — نواة البكسل والتاريخ والتكبير', () => {
  afterEach(() => {
    releaseRefineBgScratchBuffers();
  });

  it('تمسح الفرشاة بصلابة 100% بشكل حاد وبصلابة 0% بتدرج ناعم نحو الحافة', () => {
    const orig = makeBuffer(21, 21, [200, 150, 100, 255]);

    const hardTarget = makeBuffer(21, 21, [200, 150, 100, 255]);
    const hardDirty = applyBrushSegment(hardTarget, orig, 10, 10, 10, 10, {
      tool: 'erase',
      brushSize: 12,
      hardness: 100,
    });
    expect(hardDirty).not.toBeNull();
    expect(getPixel(hardTarget, 10, 10)[3]).toBe(0);
    expect(getPixel(hardTarget, 14, 10)[3]).toBe(0);

    const softTarget = makeBuffer(21, 21, [200, 150, 100, 255]);
    const softDirty = applyBrushSegment(softTarget, orig, 10, 10, 10, 10, {
      tool: 'erase',
      brushSize: 12,
      hardness: 0,
    });
    expect(softDirty).not.toBeNull();
    const centerAlpha = getPixel(softTarget, 10, 10)[3];
    const midAlpha = getPixel(softTarget, 13, 10)[3];
    const outerAlpha = getPixel(softTarget, 15, 10)[3];
    expect(centerAlpha).toBe(0);
    expect(midAlpha).toBeGreaterThan(0);
    expect(midAlpha).toBeLessThan(outerAlpha);
    expect(outerAlpha).toBeLessThan(255);
  });

  it('تسترجع أداة الاسترجاع اللون والشفافية بسلاسة من الصورة الأصلية', () => {
    const orig = makeBuffer(15, 15, [80, 140, 210, 255]);
    const target = makeBuffer(15, 15, [0, 0, 0, 0]);

    const dirty = applyBrushSegment(target, orig, 7, 7, 7, 7, {
      tool: 'restore',
      brushSize: 10,
      hardness: 100,
    });

    expect(dirty).not.toBeNull();
    expect(getPixel(target, 7, 7)).toEqual([80, 140, 210, 255]);
    expect(getPixel(target, 0, 0)).toEqual([0, 0, 0, 0]);
  });

  it('تشذّب أداة تشذيب الحواف الهالة على الحواف فقط دون مساس بالداخل المصمت', () => {
    const orig = makeBuffer(15, 15, [40, 80, 160, 255]);
    const target = makeBuffer(15, 15, [0, 0, 0, 0]);

    // مربع مصمت من (3..11, 3..11) بلون الجلد الداخلي، وحافة ملوّثة بالأبيض عند (3, 7)
    for (let y = 3; y <= 11; y++) {
      for (let x = 3; x <= 11; x++) {
        setPixel(target, x, y, [50, 90, 160, 255]);
      }
    }
    setPixel(target, 3, 7, [240, 240, 240, 180]);

    const dirty = applyBrushSegment(target, orig, 7, 7, 7, 7, {
      tool: 'defringe',
      brushSize: 14,
      hardness: 100,
    });

    expect(dirty).not.toBeNull();
    // البكسل الداخلي العميق (7,7) المحاط بجيران مصمتين لا يُمس إطلاقاً
    expect(getPixel(target, 7, 7)).toEqual([50, 90, 160, 255]);
    // البكسل الطرفي (3,7) خُفّفت شفافيته وقُرّب لونه من الداخل بعيداً عن الهالة البيضاء
    const edge = getPixel(target, 3, 7);
    expect(edge[3]).toBeLessThan(180);
    expect(edge[0]).toBeLessThan(240);
  });

  it('يمسح التحديد الذكي المنطقة المتصلة فقط أو كامل الصورة مع تنعيم الحواف وتجاهل الشفاف', () => {
    const orig = makeBuffer(10, 10, [255, 255, 255, 255]);
    // حاجز داكن يفصل اليسار عن اليمين في العمود x = 5
    for (let y = 0; y < 10; y++) {
      setPixel(orig, 5, y, [20, 20, 20, 255]);
    }
    // بكسل انتقال رمادي فاتح مجاور للمنطقة البيضاء لاختبار تنعيم الحواف
    setPixel(orig, 4, 2, [230, 230, 230, 255]);

    const targetContig = makeBuffer(10, 10, [255, 255, 255, 255]);
    const res1 = applyMagicEraser(targetContig, orig, 1, 2, {
      tolerance: 5,
      contiguous: true,
      featherEdge: true,
    });
    expect(res1.erasedCount).toBeGreaterThan(0);
    expect(getPixel(targetContig, 1, 2)[3]).toBe(0);
    // الجهة الأخرى من الحاجز لم تُمس
    expect(getPixel(targetContig, 8, 2)[3]).toBe(255);
    // النقر مرة ثانية على نفس البكسل الشفاف لا ينتج عملية جديدة
    const resEmpty = applyMagicEraser(targetContig, orig, 1, 2, {
      tolerance: 5,
      contiguous: true,
      featherEdge: true,
    });
    expect(resEmpty.erasedCount).toBe(0);
    expect(resEmpty.dirtyRect).toBeNull();

    // الوضع غير المتصل يمسح الجهتين المتشابهتين معاً
    const targetGlobal = makeBuffer(10, 10, [255, 255, 255, 255]);
    const resGlobal = applyMagicEraser(targetGlobal, orig, 1, 2, {
      tolerance: 5,
      contiguous: false,
      featherEdge: false,
    });
    expect(resGlobal.erasedCount).toBeGreaterThan(res1.erasedCount);
    expect(getPixel(targetGlobal, 8, 2)[3]).toBe(0);
    expect(getPixel(targetGlobal, 5, 2)[3]).toBe(255);
  });

  it('يدير مكدس التاريخ التراجع والإعادة وبتر الفروع وإعادة التعيين القابلة للتراجع', () => {
    const s0 = new Uint8ClampedArray([1, 1, 1, 255]);
    const s1 = new Uint8ClampedArray([2, 2, 2, 255]);
    const s2 = new Uint8ClampedArray([3, 3, 3, 255]);
    const s3 = new Uint8ClampedArray([4, 4, 4, 255]);

    const stack = new RefineHistoryStack(s0);
    expect(stack.canUndo).toBe(false);
    expect(stack.canRedo).toBe(false);
    expect(stack.isDirty).toBe(false);

    stack.push(s1);
    stack.push(s2);
    expect(stack.canUndo).toBe(true);
    expect(stack.isDirty).toBe(true);

    expect(Array.from(stack.undo()!)).toEqual([2, 2, 2, 255]);
    expect(stack.canRedo).toBe(true);
    expect(Array.from(stack.redo()!)).toEqual([3, 3, 3, 255]);

    // تراجع ثم دفع جديد يبتر فرع الإعادة
    stack.undo();
    stack.push(s3);
    expect(stack.canRedo).toBe(false);

    // إعادة التعيين ترجع للأصل مع إبقاء Ctrl+Z ممكناً
    const resetSnap = stack.resetToInitial();
    expect(Array.from(resetSnap!)).toEqual([1, 1, 1, 255]);
    expect(stack.canUndo).toBe(true);
    expect(Array.from(stack.undo()!)).toEqual([4, 4, 4, 255]);

    expect(getRefineHistoryLimit(60_000_000)).toBe(3);
    expect(getRefineHistoryLimit(20_000_000)).toBe(6);
    expect(getRefineHistoryLimit(1_000_000)).toBe(15);
  });

  it('يحسب التكبير حول نقطة المؤشر بدقة ضمن الحدود المسموحة', () => {
    const cursor = { x: 80, y: -40 };
    const worldBeforeX = (cursor.x - 10) / 2;
    const worldBeforeY = (cursor.y - 20) / 2;

    const next = computeZoomAroundPoint(2, { x: 10, y: 20 }, 4, cursor);
    expect(next.scale).toBe(4);
    const worldAfterX = (cursor.x - next.pan.x) / next.scale;
    const worldAfterY = (cursor.y - next.pan.y) / next.scale;
    expect(worldAfterX).toBeCloseTo(worldBeforeX, 5);
    expect(worldAfterY).toBeCloseTo(worldBeforeY, 5);

    expect(computeZoomAroundPoint(1, { x: 0, y: 0 }, 99, cursor).scale).toBe(REFINE_MAX_SCALE);
    expect(computeZoomAroundPoint(1, { x: 0, y: 0 }, 0.01, cursor).scale).toBe(REFINE_MIN_SCALE);
  });
});

class MockRefineImage {
  width = 20;
  height = 20;
  naturalWidth = 20;
  naturalHeight = 20;
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private value = '';
  set src(value: string) {
    this.value = value;
    if (value) queueMicrotask(() => this.onload?.());
  }
  get src() {
    return this.value;
  }
}

describe('RefineBgDialog & SlotProperties — الواجهة والاختصارات وتكامل الكولاج', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useEditorStore.getState().reset();
    vi.stubGlobal('Image', MockRefineImage);

    const backing = new Uint8ClampedArray(20 * 20 * 4);
    backing.fill(255);
    const ctx = {
      clearRect: vi.fn(),
      drawImage: vi.fn(),
      getImageData: vi.fn(() => ({
        width: 20,
        height: 20,
        data: new Uint8ClampedArray(backing),
      })),
      putImageData: vi.fn((imgData: ImageData) => {
        backing.set(imgData.data);
      }),
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      ctx as unknown as CanvasRenderingContext2D,
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    releaseRefineBgScratchBuffers();
  });

  it('يعرض الأدوات الخمس وخلفيات المعاينة والخيارات السياقية ويدعم اختصارات لوحة المفاتيح', async () => {
    render(
      <TooltipProvider>
        <RefineBgDialog
          open
          onOpenChange={vi.fn()}
          element={{
            id: 'img-1',
            imageSrc: '/local-image/cutout.png',
            originalImageSrc: '/local-image/orig.png',
          }}
          onSave={vi.fn()}
        />
      </TooltipProvider>,
    );

    const compareBtn = screen.getByRole('button', { name: 'مقارنة الأصل' });
    await waitFor(() => expect(compareBtn).toBeEnabled());

    // الأدوات الخمس
    expect(screen.getByRole('button', { name: /ممحاة/ })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByRole('button', { name: /استرجاع/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /تشذيب الحواف/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /تحديد ذكي/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /تحريك/ })).toBeInTheDocument();

    // خلفيات المعاينة الخمس بما فيها القناع الأحمر
    expect(screen.getByRole('button', { name: 'شفاف' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'أبيض' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'أسود' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'أزرق' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'قناع أحمر' })).toBeInTheDocument();

    // منزلقا الفرشاة (الحجم + الصلابة)
    expect(screen.getByText('حجم الفرشاة')).toBeInTheDocument();
    expect(screen.getByText('صلابة الفرشاة')).toBeInTheDocument();

    // اختصارات المفاتيح: [ و ] لتعديل الحجم، w للتحديد الذكي، + و 0 للتكبير/الملاءمة
    fireEvent.keyDown(window, { key: ']' });
    expect(screen.getByDisplayValue('29')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: '[' });
    expect(screen.getByDisplayValue('24')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'w' });
    expect(screen.getByRole('button', { name: /تحديد ذكي/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByText('منطقة متصلة فقط')).toBeInTheDocument();
    expect(screen.getByText('تنعيم الحواف')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: '+' });
    expect(screen.getByRole('button', { name: 'نسبة التكبير الحالية' })).toHaveTextContent('125%');
    fireEvent.keyDown(window, { key: '0' });
    expect(screen.getByRole('button', { name: 'نسبة التكبير الحالية' })).toHaveTextContent('100%');

    // الضغط المطول للمقارنة ثم الرفع
    fireEvent.pointerDown(compareBtn);
    expect(compareBtn).toHaveAttribute('aria-pressed', 'true');
    fireEvent.pointerUp(window);
    expect(compareBtn).toHaveAttribute('aria-pressed', 'false');
  });

  it('يتيح في خصائص خلية الكولاج استعادة الأصل ومقارنته وتعديل العزل يدوياً مع حفظ التحويلات', async () => {
    const uploadPromise = Promise.resolve<UploadMediaResult>({
      imageSrc: '/local-image/slot-refined.png',
    });
    vi.mocked(uploadCanvasBlob).mockReturnValueOnce(uploadPromise);

    const slot: CanvasSlot = {
      id: 'slot-1',
      cellIndex: 0,
      x: 0,
      y: 0,
      w: 0.5,
      h: 0.5,
      imageSrc: '/local-image/slot-bg-removed.png',
      originalImageSrc: '/local-image/slot-orig.png',
      zoom: 1.4,
      dragX: 12,
      dragY: -8,
    };

    useEditorStore.setState({
      mode: 'collage',
      slots: [slot],
    });

    function Harness() {
      const liveSlot = useEditorStore((s) => s.slots.find((item) => item.id === 'slot-1'))!;
      const updateSlot = useEditorStore((s) => s.updateSlot);
      return <SlotProperties slot={liveSlot} onUpdate={updateSlot} />;
    }

    render(
      <TooltipProvider>
        <Harness />
      </TooltipProvider>,
    );

    expect(screen.getByRole('button', { name: 'استعادة الأصل' })).toBeInTheDocument();
    const compareSlotBtn = screen.getByRole('button', { name: 'مقارنة الأصل' });
    expect(compareSlotBtn).toBeInTheDocument();
    const refineBtn = screen.getByRole('button', { name: 'تعديل العزل يدوياً' });
    expect(refineBtn).toBeInTheDocument();

    // مقارنة الأصل بالضغط المطول ثم الرفع
    fireEvent.pointerDown(compareSlotBtn);
    expect(useEditorStore.getState().slots[0].imageSrc).toBe('/local-image/slot-orig.png');
    fireEvent.pointerUp(window);
    expect(useEditorStore.getState().slots[0].imageSrc).toBe('/local-image/slot-bg-removed.png');

    // فتح حوار تعديل العزل يدوياً وحفظ النتيجة
    fireEvent.click(refineBtn);
    const saveBtn = await screen.findByRole('button', { name: 'حفظ' }, { timeout: 5000 });
    await waitFor(() => expect(saveBtn).toBeEnabled());
    await act(async () => {
      fireEvent.click(saveBtn);
      await uploadPromise;
    });

    await waitFor(() => {
      const updated = useEditorStore.getState().slots[0];
      expect(updated.imageSrc).toBe('/local-image/slot-refined.png');
      expect(updated.originalImageSrc).toBe('/local-image/slot-orig.png');
      expect(updated.zoom).toBe(1.4);
      expect(updated.dragX).toBe(12);
      expect(updated.dragY).toBe(-8);
    });

    // استعادة الأصل تمسح originalImageSrc وتعيد الصورة الأصلية
    fireEvent.click(screen.getByRole('button', { name: 'استعادة الأصل' }));
    const restored = useEditorStore.getState().slots[0];
    expect(restored.imageSrc).toBe('/local-image/slot-orig.png');
    expect(restored.originalImageSrc).toBeUndefined();
  });
});
