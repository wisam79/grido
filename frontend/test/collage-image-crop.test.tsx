import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { Stage, Layer } from 'react-konva';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import golden from '../../test-fixtures/print-crop-golden.json';
import { KonvaCollageImage } from '../src/components/editor/konva/elements/collage-image';
import { SlotProperties } from '../src/components/editor/properties/slot-properties';
import { TooltipProvider } from '../src/components/ui/tooltip';
import {
  useCanvasInteraction,
  resetCanvasInteraction,
} from '../src/lib/canvas/canvas-interaction-store';
import { captureStageBlob, isStageCaptureActive } from '../src/lib/canvas/konva-export-utils';
import { useEditorStore } from '../src/lib/editor-store';
import { getDocumentSession } from '../src/lib/io/document-session';

import type Konva from 'konva';
import type { Root } from 'react-dom/client';

vi.mock('../src/lib/wails-env', () => ({ wailsIsDesktop: () => false }));

vi.mock('../src/components/editor/dialogs/crop-dialog', () => ({
  CropDialog: ({ onCropSave }: { onCropSave: (cropped: string) => void | Promise<void> }) => (
    <button type="button" onClick={() => void onCropSave('data:image/png;base64,Y3JvcHBlZA==')}>
      تأكيد القص التجريبي
    </button>
  ),
}));

/**
 * انحدار إطار الصورة داخل خانة الكولاج:
 *
 * كل حسابات القصّة (object-fit: cover + zoom + dragX/dragY) يجب أن تتم على
 * أبعاد الصورة المُمرَّرة لعقدة Konva فعلياً — وهي نسخة العرض المخفّضة
 * (سقف 2048px من display-image.ts) للصور الأكبر من السقف — لأن Konva يطبّق
 * cropX/cropY/cropWidth/cropHeight على تلك النسخة نفسها (shapes/Image.js).
 *
 * الانحدار المُصلَّح: الحساب كان على أبعاد الأصل، فكانت القصّة تقع خارج
 * نطاق النسخة المخفّضة وتظهر الصورة مصغَّرة ومزاحة داخل الخلية. أوضح تجلٍّ:
 * لقطة «نقل التصميم إلى الكولاج» (2480px+) كانت تظهر بحجم أصغر من الوضع الحر.
 */

const noop = () => {};
class MockContext2D {
  canvas: unknown = null;
  globalAlpha = 1;
  globalCompositeOperation = 'source-over';
  imageSmoothingEnabled = true;
  fillStyle = '#000';
  strokeStyle = '#000';
  lineWidth = 1;
  font = '10px sans-serif';
  shadowBlur = 0;
  shadowColor = 'rgba(0,0,0,0)';
  shadowOffsetX = 0;
  shadowOffsetY = 0;
  scale = noop;
  rotate = noop;
  translate = noop;
  transform = noop;
  setTransform = noop;
  resetTransform = noop;
  save = noop;
  restore = noop;
  beginPath = noop;
  closePath = noop;
  moveTo = noop;
  lineTo = noop;
  bezierCurveTo = noop;
  quadraticCurveTo = noop;
  arc = noop;
  arcTo = noop;
  ellipse = noop;
  rect = noop;
  fill = noop;
  stroke = noop;
  clip = noop;
  clearRect = noop;
  fillRect = noop;
  strokeRect = noop;
  fillText = noop;
  strokeText = noop;
  drawImage = noop;
  createImageData = () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 });
  getImageData = () => ({ data: new Uint8ClampedArray(4), width: 1, height: 1 });
  putImageData = noop;
  createLinearGradient = () => ({ addColorStop: noop });
  createRadialGradient = () => ({ addColorStop: noop });
  createPattern = () => null;
  measureText = () => ({ width: 0 });
}

function installCanvasMock() {
  (HTMLCanvasElement.prototype as unknown as { getContext: unknown }).getContext = function (
    this: HTMLCanvasElement,
  ) {
    const self = this as HTMLCanvasElement & { __mockCtx?: MockContext2D };
    if (!self.__mockCtx) {
      self.__mockCtx = new MockContext2D();
      (self.__mockCtx as { canvas: unknown }).canvas = self;
    }
    return self.__mockCtx;
  };
}

// ── محاكاة Image: أبعاد مُعلنة من خريطة + تحميل فوري في ميكروتاسك ──
const imageDims = new Map<string, { w: number; h: number }>();

class MockImage {
  onload: ((e: unknown) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  complete = false;
  naturalWidth = 0;
  naturalHeight = 0;
  width = 0;
  height = 0;
  private _src = '';
  decode() {
    return Promise.resolve();
  }
  set src(v: string) {
    this._src = v;
    const dims = imageDims.get(v) ?? { w: 100, h: 100 };
    this.naturalWidth = dims.w;
    this.naturalHeight = dims.h;
    this.width = dims.w;
    this.height = dims.h;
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

/** يُركِّب الخانة داخل Stage حقيقي ويُعيد عقدة Konva.Image بعد اكتمال التحميل */
async function mountSlot(
  props: { srcW: number; srcH: number; slotW: number; slotH: number } & Partial<{
    zoom: number;
    dragX: number;
    dragY: number;
    draggable: boolean;
    rotation: number;
    flipX: boolean;
    brightness: number;
    cropMode?: 'legacy' | 'centered';
    onUpdateOffsets: (x: number, y: number) => void;
  }>,
): Promise<Konva.Image> {
  const {
    srcW,
    srcH,
    slotW,
    slotH,
    zoom,
    dragX,
    dragY,
    draggable,
    rotation,
    flipX,
    brightness,
    cropMode,
    onUpdateOffsets,
  } = props;
  const keyParts = [srcW, srcH];
  const src = `test://crop-${keyParts.join('x')}.png`;
  imageDims.set(src, { w: srcW, h: srcH });

  const stageRef: { current: Konva.Stage | null } = { current: null };
  await act(async () => {
    root.render(
      <Stage
        width={400}
        height={300}
        ref={(s: Konva.Stage | null) => {
          stageRef.current = s;
        }}
      >
        <Layer>
          <KonvaCollageImage
            id="slot-probe"
            imageSrc={src}
            width={slotW}
            height={slotH}
            canvasWidth={400}
            zoom={zoom}
            dragX={dragX}
            dragY={dragY}
            draggable={draggable}
            rotation={rotation}
            flipX={flipX}
            brightness={brightness}
            cropMode={cropMode}
            onUpdateOffsets={onUpdateOffsets}
          />
        </Layer>
      </Stage>,
    );
    // إفراغ الميكرومهام: تحميل useAsyncImage + نسخة العرض المخفّضة
    await Promise.resolve();
  });

  const immediateFound = stageRef.current?.find('Image') ?? [];
  if (immediateFound.length > 0) {
    return immediateFound[0] as Konva.Image;
  }

  // العقدة لا تُركَّب إلا بعد تحميل الصورة (useAsyncImage) — ننتظر ظهورها
  return await waitFor(() => {
    const found = stageRef.current?.find('Image') ?? [];
    expect(found.length).toBeGreaterThan(0);
    return found[0] as Konva.Image;
  });
}

let root: Root;
let container: HTMLDivElement;

describe('KonvaCollageImage — إطار الصورة داخل الخانة (فضاء نسخة العرض)', () => {
  beforeEach(() => {
    resetCanvasInteraction();
    useEditorStore.setState({ canvasZoom: 1 });
    installCanvasMock();
    globalThis.Image = MockImage as unknown as typeof Image;
    document.body.innerHTML = '<div id="root"></div>';
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetCanvasInteraction();
    container.remove();
    globalThis.Image = RealImage;
    imageDims.clear();
  });

  it('صورة أصغر من سقف العرض: القصّة cover ممركزة على الصورة الكاملة', async () => {
    // 600×800 (أطول جهة ≤ 2048 → تُعرض الأصل نفسها)
    // خلية 200×400 (نسبة 0.5) → القصّة: sh=800، sw=400، sx=100
    const node = await mountSlot({ srcW: 600, srcH: 800, slotW: 200, slotH: 400 });
    expect(node.cropWidth()).toBe(400);
    expect(node.cropHeight()).toBe(800);
    expect(node.cropX()).toBe(100);
    expect(node.cropY()).toBe(0);
  });

  it('صورة أكبر من سقف العرض (لقطة النقل): القصّة على نسخة العرض المخفّضة فتملأ الخلية كاملة', async () => {
    // لقطة النقل 2480×3508 تُعرض بنسخة 1448×2048 (مقياس 2048/3508)
    // خلية 200×400 → القصّة المتوقعة: sh=2048، sw=1024، sx=(1448-1024)/2=212 —
    // كان الانحدار يعطي sw=1742/sx=174 (فضاء الأصل) فتظهر الصورة مصغَّرة ومزاحة.
    const node = await mountSlot({ srcW: 2480, srcH: 3508, slotW: 200, slotH: 400 });
    expect(node.cropWidth()).toBe(1024);
    expect(node.cropHeight()).toBe(2048);
    expect(node.cropX()).toBe(212);
    expect(node.cropY()).toBe(0);
  });

  it('dragX بالفضاء الأصلي يُعاد قياسه لفضاء نسخة العرض', async () => {
    // أصل 4096×4096 → نسخة عرض 2048×2048 (srcToShown = 0.5)
    // خلية مربعة 300×300 مع zoom=2: sw=2048/2=1024، defaultSx=512.
    // dragX=200 (أصلي) → 100 معروض: sx = defaultSx(512) + 100 = 612 —
    // كان الانحدار يكتب 200 فيزيح بمقدار فضاء الأصل بدل فضاء العرض.
    const node = await mountSlot({
      srcW: 4096,
      srcH: 4096,
      slotW: 300,
      slotH: 300,
      zoom: 2,
      dragX: 200,
      cropMode: 'centered',
    });
    expect(node.cropX()).toBe(612);
    expect(node.cropWidth()).toBe(1024);
  });

  it('يتمركز التكبير في كلا المحورين بدلاً من الارتكاز على الحافة عند 0', async () => {
    const node = await mountSlot({
      srcW: 800,
      srcH: 600,
      slotW: 400,
      slotH: 300,
      zoom: 2,
      dragX: 0,
      dragY: 0,
      cropMode: 'centered',
    });
    expect(node.cropWidth()).toBe(400);
    expect(node.cropHeight()).toBe(300);
    expect(node.cropX()).toBe(200);
    expect(node.cropY()).toBe(150);
  });

  it('KonvaCollageImage preserves legacy baseline when cropMode is omitted', async () => {
    const legacyNode = await mountSlot({
      srcW: 800,
      srcH: 600,
      slotW: 400,
      slotH: 200,
      zoom: 2,
      dragX: 0,
      dragY: 0,
    });
    expect(legacyNode.crop()).toEqual({ x: 0, y: 200, width: 400, height: 200 });
  });

  it('KonvaCollageImage centers both axes when cropMode="centered"', async () => {
    const centeredNode = await mountSlot({
      srcW: 800,
      srcH: 600,
      slotW: 400,
      slotH: 200,
      zoom: 2,
      dragX: 0,
      dragY: 0,
      cropMode: 'centered',
    });
    expect(centeredNode.crop()).toEqual({ x: 200, y: 200, width: 400, height: 200 });
  });

  it('دورة السحب ذهاباً وإياباً لصورة مخفّضة: الإزاحة تعود لفضاء الأصل بلا قفزة', async () => {
    // أصل 4096×4096 → عرض 2048×2048 (النسبة 0.5)، خلية مربعة 300×300 مع
    // zoom=2 وdragX=200 (أصلي): العرض الأولي sx=512+100=612. سحب بصفر حركة ثم
    // onDragEnd يجب أن يكتب للستور 200 نفسها (فضاء الأصل) لا 50 (قسمة مزدوجة)
    // ولا 400 (تراكم بفضاء خاطئ) — وإلا قفز الإطار عند أول سحب.
    const onUpdateOffsets = vi.fn();
    const node = await mountSlot({
      srcW: 4096,
      srcH: 4096,
      slotW: 300,
      slotH: 300,
      zoom: 2,
      dragX: 200,
      draggable: true,
      cropMode: 'centered',
      onUpdateOffsets,
    });
    expect(node.cropX()).toBe(612);

    await act(async () => {
      node.fire('dragstart', { target: node });
      node.fire('dragmove', { target: node });
      node.fire('dragend', { target: node });
      await Promise.resolve();
    });

    expect(onUpdateOffsets).toHaveBeenCalledTimes(1);
    expect(onUpdateOffsets).toHaveBeenCalledWith(200, 0);
    // الإطار ثابت بعد دورة صفرية: لا قفزة من خلط الفضاءين
    expect(node.cropX()).toBe(612);
  });

  it.each([90, 270, -90, 450])(
    'ربع الدورة %s يملأ الخانة غير المربعة دون تمديد',
    async (rotation) => {
      const node = await mountSlot({
        srcW: 400,
        srcH: 200,
        slotW: 200,
        slotH: 400,
        rotation,
        flipX: true,
      });
      expect(node.width()).toBe(400);
      expect(node.height()).toBe(200);
      expect(node.cropWidth()).toBe(400);
      expect(node.cropHeight()).toBe(200);
      const box = node.getClientRect({ relativeTo: node.getLayer()! });
      expect(box.x).toBeCloseTo(0);
      expect(box.y).toBeCloseTo(0);
      expect(box.width).toBeCloseTo(200);
      expect(box.height).toBeCloseTo(400);
    },
  );

  it('يبطل الكاش عند تعديل القص ويعيده مرة واحدة بعد استقرار التغييرات البرمجية', async () => {
    const props = { srcW: 600, srcH: 800, slotW: 200, slotH: 400, brightness: 120 };
    const node = await mountSlot(props);
    expect(node.isCached()).toBe(true);
    const cache = vi.spyOn(node, 'cache');
    vi.useFakeTimers();

    expect(await mountSlot({ ...props, zoom: 2 })).toBe(node);
    expect(node.isCached()).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(499);
    });
    expect(cache).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(cache).toHaveBeenCalledTimes(1);
    expect(node.isCached()).toBe(true);

    // تغيير القص أثناء نافذة التسوية يعيد ضبط المؤقت ولا يخبز مرتين.
    cache.mockClear();
    await mountSlot({ ...props, zoom: 2, dragX: 20, dragY: 10 });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(300);
    });
    await mountSlot(props);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(499);
    });
    expect(cache).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(cache).toHaveBeenCalledTimes(1);

    // الاستعادة عبر props (مسار Undo/Redo) تغيّر القص ولو بقيت أبعاد العقدة ثابتة.
    cache.mockClear();
    await mountSlot({ ...props, zoom: 2, dragX: 20 });
    expect(node.isCached()).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(cache).toHaveBeenCalledTimes(1);
  });

  it('لا يعيد الكاش أثناء السحب وينظف المؤقت عند فك العقدة', async () => {
    const props = {
      srcW: 600,
      srcH: 800,
      slotW: 200,
      slotH: 400,
      brightness: 120,
      draggable: true,
    };
    const node = await mountSlot(props);
    const cache = vi.spyOn(node, 'cache');
    vi.useFakeTimers();
    await act(async () => {
      node.fire('dragstart', { target: node });
      node.cropX(30);
      useEditorStore.setState({ canvasZoom: 2 });
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(useCanvasInteraction.getState().isDragging).toBe(true);
    expect(node.isCached()).toBe(false);
    expect(cache).not.toHaveBeenCalled();
    await act(async () => {
      node.fire('dragend', { target: node });
      await vi.advanceTimersByTimeAsync(499);
    });
    expect(useCanvasInteraction.getState().isDragging).toBe(false);
    expect(cache).not.toHaveBeenCalled();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(cache).toHaveBeenCalledTimes(1);
    expect(node.isCached()).toBe(true);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(cache).toHaveBeenCalledTimes(1);

    cache.mockClear();
    await act(async () => {
      node.cropX(40);
      root.render(null);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    expect(cache).not.toHaveBeenCalled();
  });

  it('يلتقط الفلاتر من الأصل حتى قبل انتهاء مؤقت القص ولا يغيّر الكاش أثناء الالتقاط', async () => {
    const node = await mountSlot({
      srcW: 4096,
      srcH: 4096,
      slotW: 300,
      slotH: 300,
      brightness: 120,
      zoom: 2,
    });
    const stage = node.getStage()!;
    vi.useFakeTimers();
    await act(async () => {
      node.cropX(100);
    });
    expect(node.isCached()).toBe(false);
    let finish: BlobCallback | undefined;
    vi.spyOn(stage, 'toCanvas').mockImplementation(() => {
      expect(isStageCaptureActive(stage)).toBe(true);
      expect(node.isCached()).toBe(true);
      expect(node.cropX()).toBe(200);
      const canvas = document.createElement('canvas');
      canvas.toBlob = (callback) => {
        finish = callback;
      };
      return canvas;
    });
    const cache = vi.spyOn(node, 'cache');
    const capture = captureStageBlob(stage, 2, 'image/png', 1, undefined, {
      useFullResolution: true,
    });
    // ملكية الصور: captureStageBlob ينتظر جلب الأصول الغائبة عن الخريطة
    // (preloadImagesForFullResolution) قبل الترقية المتزامنة — فاستدعاء
    // cache() الترقية نفسه يقع بعد أول await داخل الالتقاط لا قبله. نفرّغ
    // المهام الدقيقة أولاً ليلتقط القياس القياسي بعد اكتمال الترقية، ثم
    // نتحقق أن تقدم مؤقت القص خلال الالتقاط لا يضيف أي cache() إضافي.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    const captureCalls = cache.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1500);
    });
    expect(cache).toHaveBeenCalledTimes(captureCalls);
    finish!(new Blob(['ok']));
    await capture;
    expect(isStageCaptureActive(stage)).toBe(false);
    expect(node.cropX()).toBe(100);
    expect(node.isCached()).toBe(true);
  });

  it.each(['holding', 'mounting late', 'releasing during capture'] as const)(
    'captures the edited collage bitmap and preserves alpha/crop while %s',
    async (scenario) => {
      const node = await mountSlot({
        srcW: 1000,
        srcH: 500,
        slotW: 300,
        slotH: 200,
        zoom: 2,
        dragX: 40,
        cropMode: 'centered',
      });
      const stage = node.getStage()!;
      node.getParent()!.id('capture-target');
      const edited = node.image();
      const editedCrop = node.crop();
      const originalSrc = `test://comparison-${scenario.replaceAll(' ', '-')}.png`;
      imageDims.set(originalSrc, { w: 1000, h: 2000 });
      const startHold = async () => {
        await act(async () =>
          useCanvasInteraction.setState({
            originalImagePreview: {
              kind: 'slot',
              id: 'slot-probe',
              editedSrc: 'test://crop-1000x500.png',
              originalSrc,
              session: getDocumentSession(),
            },
          }),
        );
        return waitFor(() => {
          const images = stage.find<Konva.Image>('Image');
          expect(images).toHaveLength(2);
          expect(images[0]).toBe(node);
          return images[1];
        });
      };
      let preview = scenario === 'mounting late' ? undefined : await startHold();
      if (preview) {
        expect(node.opacity()).toBe(0); // Original alpha cannot reveal the edited pixels underneath.
        expect(node.image()).toBe(edited);
        expect(node.crop()).toEqual(editedCrop);
        expect(preview.isVisible()).toBe(true);
        expect(preview.isListening()).toBe(false);
        expect(preview.crop()).toEqual({ x: 290, y: 833, width: 500, height: 333 });
      }
      let finishReadiness!: () => void;
      const readiness = new Promise<void>((resolve) => {
        finishReadiness = resolve;
      });
      const previousFonts = Object.getOwnPropertyDescriptor(document, 'fonts');
      Object.defineProperty(document, 'fonts', { configurable: true, value: { ready: readiness } });
      try {
        let encode!: BlobCallback;
        const toCanvas = vi.spyOn(stage, 'toCanvas').mockImplementation(() => {
          expect(node.opacity()).toBe(1);
          expect(node.image()).toBe(edited);
          expect(node.crop()).toEqual(editedCrop);
          expect(preview!.isVisible()).toBe(false);
          const canvas = document.createElement('canvas');
          canvas.toBlob = (callback) => {
            encode = callback;
          };
          return canvas;
        });
        const result = captureStageBlob(stage, 2, 'image/png', undefined, undefined, {
          readiness: { fonts: true, images: true },
          useFullResolution: true,
          requireImageNodeIds: ['capture-target'],
          includeNodeIds: ['capture-target'],
        });
        await vi.waitFor(() => expect(isStageCaptureActive(stage)).toBe(true));
        if (!preview) preview = await startHold();
        expect(preview.isVisible()).toBe(false);
        expect(node.opacity()).toBe(1);
        expect(toCanvas).not.toHaveBeenCalled();
        const readPreviewBitmap = vi.spyOn(preview, 'image');
        finishReadiness();
        await vi.waitFor(() => expect(encode).toBeTypeOf('function'));
        expect(readPreviewBitmap).not.toHaveBeenCalled();
        if (scenario === 'releasing during capture') act(() => resetCanvasInteraction());
        encode(new Blob(['edited collage']));
        await expect(result).resolves.toBeInstanceOf(Blob);
        expect(node.image()).toBe(edited);
        expect(node.crop()).toEqual(editedCrop);
        if (scenario === 'releasing during capture') {
          expect(stage.find('Image')).toEqual([node]);
          expect(node.opacity()).toBe(1);
        } else {
          expect(preview.isVisible()).toBe(true);
          expect(node.opacity()).toBe(0);
          act(() => resetCanvasInteraction());
          expect(stage.find('Image')).toEqual([node]);
          expect(node.opacity()).toBe(1);
        }
      } finally {
        if (previousFonts) Object.defineProperty(document, 'fonts', previousFonts);
        else Reflect.deleteProperty(document, 'fonts');
      }
    },
  );

  it('captureStageBlob: يسلّسل لقطات المسرح نفسه قبل تعديل حالته', async () => {
    const node = await mountSlot({
      srcW: 1200,
      srcH: 1200,
      slotW: 300,
      slotH: 300,
    });
    const stage = node.getStage()!;
    const callbacks: BlobCallback[] = [];
    const toCanvas = vi.spyOn(stage, 'toCanvas').mockImplementation(() => {
      const canvas = document.createElement('canvas');
      canvas.toBlob = (callback) => callbacks.push(callback);
      return canvas;
    });

    const first = captureStageBlob(stage, 2);
    await vi.waitFor(() => expect(callbacks).toHaveLength(1));
    const second = captureStageBlob(stage, 2);
    await Promise.resolve();
    expect(toCanvas).toHaveBeenCalledTimes(1);

    callbacks[0](new Blob(['first']));
    await first;
    await vi.waitFor(() => expect(callbacks).toHaveLength(2));
    callbacks[1](new Blob(['second']));
    await second;

    expect(toCanvas).toHaveBeenCalledTimes(2);
    expect(isStageCaptureActive(stage)).toBe(false);
  });

  it('captureStageBlob: يطبق override بعد قفل المسرح ويستعيد الصورة والحالة عند timeout', async () => {
    const node = await mountSlot({ srcW: 600, srcH: 800, slotW: 200, slotH: 300 });
    const stage = node.getStage()!;
    node.id('slot-probe');
    const originalImage = node.image();
    const originalPos = { x: 17, y: 23 };
    const originalScale = { x: 1.5, y: 1.25 };
    stage.position(originalPos);
    stage.scale(originalScale);

    const callbacks: BlobCallback[] = [];
    vi.spyOn(stage, 'toCanvas').mockImplementation((config) => {
      expect(config?.pixelRatio).toBe(0.5);
      expect(node.image()).not.toBe(originalImage);
      const scanner = stage.findOne('.magic-ai-scanner');
      expect(scanner?.isVisible()).toBe(false);
      const canvas = document.createElement('canvas');
      canvas.toBlob = (callback) => callbacks.push(callback);
      return canvas;
    });
    const scanner = new (await import('konva')).default.Group({
      name: 'magic-ai-scanner',
      visible: true,
    });
    stage.getLayers()[0].add(scanner);

    await expect(
      captureStageBlob(stage, 0.5, 'image/png', 1, undefined, {
        imageOverrides: [{ nodeId: 'slot-probe', src: 'test://override.png' }],
        toBlobTimeoutMs: 10,
      }),
    ).rejects.toMatchObject({ name: 'CaptureStageTimeoutError', phase: 'toBlob' });

    expect(callbacks).toHaveLength(1);
    expect(node.image()).toBe(originalImage);
    expect(scanner.isVisible()).toBe(true);
    expect(stage.position()).toEqual(originalPos);
    expect(stage.scale()).toEqual(originalScale);
    expect(isStageCaptureActive(stage)).toBe(false);
  });

  it('captureStageBlob: رفض/إلغاء المنتظر لا يكسر تسلسل المسرح وتعمل المسارح المختلفة باستقلال', async () => {
    const nodeA = await mountSlot({ srcW: 500, srcH: 500, slotW: 200, slotH: 200 });
    const stageA = nodeA.getStage()!;
    const callbacksA: BlobCallback[] = [];
    let stageACaptures = 0;
    vi.spyOn(stageA, 'toCanvas').mockImplementation(() => {
      const canvas = document.createElement('canvas');
      canvas.toBlob = (callback) => {
        stageACaptures += 1;
        if (stageACaptures === 1) callbacksA.push(callback);
        else callback(new Blob(['a-next']));
      };
      return canvas;
    });

    const first = captureStageBlob(stageA, 1, 'image/png', 1, undefined, {
      toBlobTimeoutMs: 1000,
    });
    await vi.waitFor(() => expect(callbacksA).toHaveLength(1));
    const controller = new AbortController();
    const queued = captureStageBlob(stageA, 1, 'image/png', 1, undefined, {
      signal: controller.signal,
      queueTimeoutMs: 1000,
    });
    controller.abort();
    await expect(queued).rejects.toMatchObject({ name: 'AbortError' });

    const containerB = document.createElement('div');
    document.body.appendChild(containerB);
    const Konva = (await import('konva')).default;
    const stageB = new Konva.Stage({ container: containerB, width: 20, height: 20 });
    stageB.add(new Konva.Layer());
    vi.spyOn(stageB, 'toCanvas').mockImplementation(() => {
      const canvas = document.createElement('canvas');
      canvas.toBlob = (callback) => callback(new Blob(['b']));
      return canvas;
    });
    await expect(captureStageBlob(stageB, 1)).resolves.toBeInstanceOf(Blob);

    callbacksA[0](new Blob(['a']));
    await expect(first).resolves.toBeInstanceOf(Blob);
    await expect(captureStageBlob(stageA, 1)).resolves.toBeInstanceOf(Blob);
    stageB.destroy();
    containerB.remove();
  });

  it('captureStageBlob(useFullResolution): يحجّم cropX/cropWidth لأبعاد الأصل أثناء الالتقاط ثم يستعيدهما', async () => {
    const node = await mountSlot({
      srcW: 4096,
      srcH: 4096,
      slotW: 300,
      slotH: 300,
      zoom: 2,
      dragX: 200,
      cropMode: 'centered',
    });
    const stage = node.getStage()!;
    expect(node.cropX()).toBe(612);
    expect(node.cropWidth()).toBe(1024);

    let capturedCropX = 0;
    let capturedCropW = 0;
    const origToCanvas = stage.toCanvas.bind(stage);
    vi.spyOn(stage, 'toCanvas').mockImplementation((cfg) => {
      capturedCropX = node.cropX();
      capturedCropW = node.cropWidth();
      const c = origToCanvas(cfg);
      c.toBlob = (cb) => cb(new Blob(['ok'], { type: 'image/png' }));
      return c;
    });

    await captureStageBlob(stage, 2, 'image/png', 1, undefined, { useFullResolution: true });

    // أثناء الالتقاط بدقة الأصل (4096 = 2× نسخة العرض 2048): القص يُضرب بـ 2
    expect(capturedCropX).toBe(1224);
    expect(capturedCropW).toBe(2048);
    // بعد انتهاء الالتقاط: تعود إحداثيات القص لنسخة العرض المخفّضة
    expect(node.cropX()).toBe(612);
    expect(node.cropWidth()).toBe(1024);
  });
});

// ═══ قانون الخصائص (fast-check) — الدفعة 6: نافذة القصّة داخل حدود الصورة ═══
describe('قوانين الخصائص — computeSlotCrop (fast-check)', () => {
  it('نافذة القصّة دائماً موجبة وداخل حدود الصورة لأي تحويل', async () => {
    const fc = (await import('fast-check')).default;
    const { computeSlotCrop } = await import('../src/lib/export/export-primitives');
    fc.assert(
      fc.property(
        fc.record({
          width: fc.integer({ min: Math.fround(1), max: 5000 }),
          height: fc.integer({ min: Math.fround(1), max: 5000 }),
        }),
        fc.record({
          w: fc.float({ min: Math.fround(10), max: Math.fround(2000), noNaN: true }),
          h: fc.float({ min: Math.fround(10), max: Math.fround(2000), noNaN: true }),
          zoom: fc.float({ min: Math.fround(1), max: Math.fround(8), noNaN: true }), // واجهة الخانة لا تنتج zoom<1
          dragX: fc.float({ min: Math.fround(-2), max: Math.fround(2), noNaN: true }),
          dragY: fc.float({ min: Math.fround(-2), max: Math.fround(2), noNaN: true }),
          rotation: fc.constantFrom(0, 90, 180, 270),
        }),
        (img, slot) => {
          const crop = computeSlotCrop(img, slot.w, slot.h, slot);
          expect(crop.sx).toBeGreaterThanOrEqual(-1e-9);
          expect(crop.sy).toBeGreaterThanOrEqual(-1e-9);
          expect(crop.sx + crop.sw).toBeLessThanOrEqual(img.width + 1e-9);
          expect(crop.sy + crop.sh).toBeLessThanOrEqual(img.height + 1e-9);
          expect(crop.sw).toBeGreaterThan(0);
          expect(crop.sh).toBeGreaterThan(0);
        },
      ),
      { numRuns: 300 },
    );
  });
});

// ═══ الحاضنة الذهبية المشتركة TS/Go (الدفعة 6.3) — test-fixtures/print-crop-golden.json ═══
// وُلدت من computeSlotCrop ولا تُعاد توليدها؛ Go يقارنها بـ computeCropFromSlot في
// print_rotation_test.go — أي تعديل على هذا الملف يتطلب مراجعة المالك.

describe('الحاضنة الذهبية المشتركة TS/Go — نافذة القصّة', () => {
  it('كل حالة من الحاضنة تطابق computeSlotCrop حرفياً', async () => {
    const { computeSlotCrop } = await import('../src/lib/export/export-primitives');
    expect(golden.cases.length).toBeGreaterThanOrEqual(8);
    for (const tc of golden.cases) {
      const crop = computeSlotCrop(
        { width: tc.input.imgW, height: tc.input.imgH },
        tc.input.wMM,
        tc.input.hMM,
        {
          zoom: tc.input.zoom,
          dragX: tc.input.dragX,
          dragY: tc.input.dragY,
          rotation: tc.input.rotation,
          cropMode: tc.input.cropMode as 'legacy' | 'centered' | undefined,
        },
      );
      const tol = golden.tolerance;
      expect(Math.abs(crop.sx - tc.expected.cropX)).toBeLessThanOrEqual(tol);
      expect(Math.abs(crop.sy - tc.expected.cropY)).toBeLessThanOrEqual(tol);
      expect(Math.abs(crop.sw - tc.expected.cropW)).toBeLessThanOrEqual(tol);
      expect(Math.abs(crop.sh - tc.expected.cropH)).toBeLessThanOrEqual(tol);
    }
  });
});

describe('SlotProperties — حفظ قص خانة الكولاج', () => {
  beforeEach(() => {
    useEditorStore.getState().reset();
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('يعيد ضبط الإزاحة والزوم ويحفظ الأصل ويدفع خطوة تراجع', async () => {
    const slot = {
      id: 'slot-crop',
      cellIndex: 0,
      x: 0,
      y: 0,
      w: 1,
      h: 1,
      imageSrc: 'working.jpg',
      originalImageSrc: 'original.jpg',
      dragX: 40,
      dragY: -15,
      zoom: 2,
    };
    useEditorStore.setState({ mode: 'collage', slots: [slot] });
    const onUpdate = useEditorStore.getState().updateSlot;
    const pushHistory = vi.spyOn(useEditorStore.getState(), 'pushHistory');

    render(
      <TooltipProvider>
        <SlotProperties slot={slot} onUpdate={onUpdate} />
      </TooltipProvider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'قص الصورة' }));
    fireEvent.click(await screen.findByRole('button', { name: 'تأكيد القص التجريبي' }));

    await waitFor(() =>
      expect(useEditorStore.getState().slots[0]).toMatchObject({
        imageSrc: 'data:image/png;base64,Y3JvcHBlZA==',
        dragX: 0,
        dragY: 0,
        zoom: 1,
        cropMode: 'centered',
        originalImageSrc: 'original.jpg',
      }),
    );
    expect(pushHistory).toHaveBeenCalledTimes(1);
  });
});

describe('cropMode backwards compatibility & independent manual-math cases', () => {
  it('legacy slot without cropMode keeps edge-pinned baseline while centered uses two-axis center', async () => {
    const { computeSlotCrop } = await import('../src/lib/export/export-primitives');
    const img = { width: 800, height: 600 };

    // Wide slot (2:1) on 4:3 image at zoom=2 -> sw=400, sh=200
    // Legacy: imgAspect (1.333) <= slotAspect (2.0) -> defaultSx = 0, defaultSy = (600-200)/2 = 200
    // Centered: defaultSx = (800-400)/2 = 200, defaultSy = (600-200)/2 = 200
    expect(computeSlotCrop(img, 400, 200, { zoom: 2, dragX: 0, dragY: 0 })).toEqual({
      sx: 0,
      sy: 200,
      sw: 400,
      sh: 200,
    });
    expect(
      computeSlotCrop(img, 400, 200, { zoom: 2, dragX: 0, dragY: 0, cropMode: 'legacy' }),
    ).toEqual({
      sx: 0,
      sy: 200,
      sw: 400,
      sh: 200,
    });
    expect(
      computeSlotCrop(img, 400, 200, { zoom: 2, dragX: 0, dragY: 0, cropMode: 'centered' }),
    ).toEqual({
      sx: 200,
      sy: 200,
      sw: 400,
      sh: 200,
    });
  });

  it('independent manual-math cases: quarter rotation, 2-axis pan, clamping, EXIF-oriented dims', async () => {
    const { computeSlotCrop } = await import('../src/lib/export/export-primitives');

    // 1) Quarter rotation (90°): slot 200x400 becomes local 400x200 (2:1)
    // Image 1200x800 (1.5) -> baseW=1200, baseH=600 -> zoom=2 -> sw=600, sh=300
    // Centered baseline: (300, 250); pan (dragX=100, dragY=-50) -> (400, 200)
    expect(
      computeSlotCrop({ width: 1200, height: 800 }, 200, 400, {
        rotation: 90,
        zoom: 2,
        dragX: 100,
        dragY: -50,
        cropMode: 'centered',
      }),
    ).toEqual({ sx: 400, sy: 200, sw: 600, sh: 300 });

    // 2) Pan clamping beyond image edges: 800x600 in 400x300 at zoom=2 -> sw=400, sh=300
    // Max sx = 400, max sy = 300
    expect(
      computeSlotCrop({ width: 800, height: 600 }, 400, 300, {
        zoom: 2,
        dragX: 9999,
        dragY: -9999,
        cropMode: 'centered',
      }),
    ).toEqual({ sx: 400, sy: 0, sw: 400, sh: 300 });

    // 3) Zoom clamping (<1 -> 1, >3 -> 3): 900x600 in 300x300 -> baseW=600, baseH=600
    expect(
      computeSlotCrop({ width: 900, height: 600 }, 300, 300, { zoom: 0.2, cropMode: 'centered' }),
    ).toEqual({ sx: 150, sy: 0, sw: 600, sh: 600 });
    expect(
      computeSlotCrop({ width: 900, height: 600 }, 300, 300, { zoom: 5, cropMode: 'centered' }),
    ).toEqual({ sx: 350, sy: 200, sw: 200, sh: 200 });

    // 4) EXIF-oriented portrait dimensions (600x1200) in square slot (300x300) at zoom=1.5
    // baseW=600, baseH=600 -> sw=400, sh=400; centered -> (100, 400)
    expect(
      computeSlotCrop({ width: 600, height: 1200 }, 300, 300, { zoom: 1.5, cropMode: 'centered' }),
    ).toEqual({ sx: 100, sy: 400, sw: 400, sh: 400 });
  });
});
