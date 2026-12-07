export type RefineTool = 'erase' | 'restore' | 'defringe' | 'pan' | 'magic';

export type RefinePreviewBg = 'checker' | 'white' | 'black' | 'blue' | 'overlay';

export interface PixelBuffer {
  width: number;
  height: number;
  data: Uint8ClampedArray;
}

export interface DirtyRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrushStrokeOptions {
  tool: 'erase' | 'restore' | 'defringe';
  brushSize: number;
  hardness: number;
}

export interface MagicEraserOptions {
  tolerance: number;
  contiguous: boolean;
  featherEdge: boolean;
}

export interface MagicEraserResult {
  erasedCount: number;
  dirtyRect: DirtyRect | null;
}

export interface ZoomViewState {
  scale: number;
  pan: { x: number; y: number };
}

export const REFINE_MIN_SCALE = 0.25;
export const REFINE_MAX_SCALE = 8;

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function buffersMatch(a: Uint8ClampedArray, b: Uint8ClampedArray): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * يحسب التكبير/التصغير متمركزاً حول نقطة المؤشر بالنسبة لمركز الحاوية،
 * حتى تبقى النقطة التي يشير إليها المستخدم ثابتة تحت المؤشر أثناء التكبير.
 */
export function computeZoomAroundPoint(
  currentScale: number,
  currentPan: { x: number; y: number },
  targetScale: number,
  cursorFromCenter: { x: number; y: number },
): ZoomViewState {
  const safeScale = Number.isFinite(currentScale) && currentScale > 0 ? currentScale : 1;
  const nextScale = clamp(targetScale, REFINE_MIN_SCALE, REFINE_MAX_SCALE);
  const worldX = (cursorFromCenter.x - currentPan.x) / safeScale;
  const worldY = (cursorFromCenter.y - currentPan.y) / safeScale;
  return {
    scale: nextScale,
    pan: {
      x: cursorFromCenter.x - worldX * nextScale,
      y: cursorFromCenter.y - worldY * nextScale,
    },
  };
}

/**
 * يطبّق ضربة فرشاة متدرجة النعومة على مخزن البكسل:
 * - erase: مسح تدريجي للشفافية بحسب الصلابة (hardness 0..100).
 * - restore: استرجاع سلس للون والشفافية من مخزن الصورة الأصلية.
 * - defringe: تشذيب ذكي للحواف وإزالة هالات اللون الخلفي مع حماية البكسلات الداخلية المصمتة.
 */
export function applyBrushSegment(
  target: PixelBuffer,
  original: PixelBuffer,
  startX: number,
  startY: number,
  endX: number,
  endY: number,
  options: BrushStrokeOptions,
): DirtyRect | null {
  const { width, height, data } = target;
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return null;
  if (options.tool === 'restore' && original.data.length < width * height * 4) return null;

  const radius = Math.max(1, options.brushSize / 2);
  const innerRatio = clamp(options.hardness, 0, 100) / 100;
  const innerR = radius * innerRatio;
  const dx = endX - startX;
  const dy = endY - startY;
  const distance = Math.hypot(dx, dy);
  const step =
    options.tool === 'defringe' ? Math.max(2, radius * 0.45) : Math.max(1, radius * 0.25);
  const steps = distance === 0 ? 0 : Math.max(1, Math.ceil(distance / step));

  let dirtyMinX = width;
  let dirtyMinY = height;
  let dirtyMaxX = -1;
  let dirtyMaxY = -1;

  for (let s = 0; s <= steps; s++) {
    const tStep = steps === 0 ? 0 : s / steps;
    const cx = startX + dx * tStep;
    const cy = startY + dy * tStep;

    const minX = Math.max(0, Math.floor(cx - radius));
    const maxX = Math.min(width - 1, Math.ceil(cx + radius));
    const minY = Math.max(0, Math.floor(cy - radius));
    const maxY = Math.min(height - 1, Math.ceil(cy + radius));
    if (minX > maxX || minY > maxY) continue;

    if (options.tool === 'defringe') {
      // نلتقط لقطة محلية بهامش 2px حتى لا تتأثر أهلية الحافة أو لون الجوار بتعديلات نفس الضربة.
      const padMinX = Math.max(0, minX - 2);
      const padMaxX = Math.min(width - 1, maxX + 2);
      const padMinY = Math.max(0, minY - 2);
      const padMaxY = Math.min(height - 1, maxY + 2);
      const snapW = padMaxX - padMinX + 1;
      const snapH = padMaxY - padMinY + 1;
      const snap = new Uint8ClampedArray(snapW * snapH * 4);
      for (let sy = 0; sy < snapH; sy++) {
        const rowStart = ((padMinY + sy) * width + padMinX) * 4;
        snap.set(data.subarray(rowStart, rowStart + snapW * 4), sy * snapW * 4);
      }

      for (let py = minY; py <= maxY; py++) {
        for (let px = minX; px <= maxX; px++) {
          const dist = Math.hypot(px - cx, py - cy);
          if (dist > radius) continue;

          const snapIdx = ((py - padMinY) * snapW + (px - padMinX)) * 4;
          const curA = snap[snapIdx + 3];
          if (curA === 0) continue;

          // حماية البكسلات الداخلية المصمتة: لا نعالج إلا الحواف شبه الشفافة أو المجاورة لشفافية.
          let isBoundary = curA < 250;
          if (!isBoundary) {
            const nMinX = Math.max(padMinX, px - 2);
            const nMaxX = Math.min(padMaxX, px + 2);
            const nMinY = Math.max(padMinY, py - 2);
            const nMaxY = Math.min(padMaxY, py + 2);
            for (let ny = nMinY; ny <= nMaxY && !isBoundary; ny++) {
              for (let nx = nMinX; nx <= nMaxX; nx++) {
                if (nx === px && ny === py) continue;
                const nSnapIdx = ((ny - padMinY) * snapW + (nx - padMinX)) * 4;
                if (snap[nSnapIdx + 3] < 200) {
                  isBoundary = true;
                  break;
                }
              }
            }
          }
          if (!isBoundary) continue;

          let weight = 1;
          if (innerRatio < 0.99 && dist > innerR) {
            const norm = clamp((dist - innerR) / (radius - innerR), 0, 1);
            weight = 1 - norm * norm * (3 - 2 * norm);
          }
          if (weight <= 0) continue;

          const idx = (py * width + px) * 4;
          const nextA = Math.max(0, Math.round(curA * (1 - 0.25 * weight)));

          // إزالة تلوث الحواف اللوني عبر مزجها بلون الجيران المصمتين (alpha >= 245) في نافذة 3×3.
          let sumR = 0;
          let sumG = 0;
          let sumB = 0;
          let opaqueCount = 0;
          const cMinX = Math.max(padMinX, px - 1);
          const cMaxX = Math.min(padMaxX, px + 1);
          const cMinY = Math.max(padMinY, py - 1);
          const cMaxY = Math.min(padMaxY, py + 1);
          for (let ny = cMinY; ny <= cMaxY; ny++) {
            for (let nx = cMinX; nx <= cMaxX; nx++) {
              if (nx === px && ny === py) continue;
              const nSnapIdx = ((ny - padMinY) * snapW + (nx - padMinX)) * 4;
              if (snap[nSnapIdx + 3] >= 245) {
                sumR += snap[nSnapIdx];
                sumG += snap[nSnapIdx + 1];
                sumB += snap[nSnapIdx + 2];
                opaqueCount++;
              }
            }
          }

          let nextR = snap[snapIdx];
          let nextG = snap[snapIdx + 1];
          let nextB = snap[snapIdx + 2];
          if (opaqueCount > 0) {
            const blend = 0.45 * weight;
            const avgR = sumR / opaqueCount;
            const avgG = sumG / opaqueCount;
            const avgB = sumB / opaqueCount;
            nextR = Math.round(nextR + (avgR - nextR) * blend);
            nextG = Math.round(nextG + (avgG - nextG) * blend);
            nextB = Math.round(nextB + (avgB - nextB) * blend);
          }

          if (
            nextR !== data[idx] ||
            nextG !== data[idx + 1] ||
            nextB !== data[idx + 2] ||
            nextA !== data[idx + 3]
          ) {
            data[idx] = nextR;
            data[idx + 1] = nextG;
            data[idx + 2] = nextB;
            data[idx + 3] = nextA;
            if (px < dirtyMinX) dirtyMinX = px;
            if (py < dirtyMinY) dirtyMinY = py;
            if (px > dirtyMaxX) dirtyMaxX = px;
            if (py > dirtyMaxY) dirtyMaxY = py;
          }
        }
      }
      continue;
    }

    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const dist = Math.hypot(px - cx, py - cy);
        if (dist > radius) continue;

        let weight = 1;
        if (innerRatio < 0.99 && dist > innerR) {
          const norm = clamp((dist - innerR) / (radius - innerR), 0, 1);
          weight = 1 - norm * norm * (3 - 2 * norm);
        }
        if (weight <= 0) continue;

        const idx = (py * width + px) * 4;
        const curA = data[idx + 3];

        if (options.tool === 'erase') {
          if (curA === 0) continue;
          const nextA = weight >= 0.99 ? 0 : Math.round(curA * (1 - weight));
          if (nextA !== curA) {
            data[idx + 3] = nextA;
            if (px < dirtyMinX) dirtyMinX = px;
            if (py < dirtyMinY) dirtyMinY = py;
            if (px > dirtyMaxX) dirtyMaxX = px;
            if (py > dirtyMaxY) dirtyMaxY = py;
          }
        } else {
          // restore
          const origA = original.data[idx + 3];
          if (origA === 0) continue;
          const origR = original.data[idx];
          const origG = original.data[idx + 1];
          const origB = original.data[idx + 2];

          const nextA = Math.min(origA, Math.max(curA, Math.round(curA + (origA - curA) * weight)));
          let nextR = data[idx];
          let nextG = data[idx + 1];
          let nextB = data[idx + 2];
          if (curA === 0 || weight >= 0.99) {
            nextR = origR;
            nextG = origG;
            nextB = origB;
          } else {
            nextR = Math.round(nextR + (origR - nextR) * weight);
            nextG = Math.round(nextG + (origG - nextG) * weight);
            nextB = Math.round(nextB + (origB - nextB) * weight);
          }

          if (
            nextR !== data[idx] ||
            nextG !== data[idx + 1] ||
            nextB !== data[idx + 2] ||
            nextA !== curA
          ) {
            data[idx] = nextR;
            data[idx + 1] = nextG;
            data[idx + 2] = nextB;
            data[idx + 3] = nextA;
            if (px < dirtyMinX) dirtyMinX = px;
            if (py < dirtyMinY) dirtyMinY = py;
            if (px > dirtyMaxX) dirtyMaxX = px;
            if (py > dirtyMaxY) dirtyMaxY = py;
          }
        }
      }
    }
  }

  if (dirtyMaxX < dirtyMinX || dirtyMaxY < dirtyMinY) return null;
  return {
    x: dirtyMinX,
    y: dirtyMinY,
    width: dirtyMaxX - dirtyMinX + 1,
    height: dirtyMaxY - dirtyMinY + 1,
  };
}

// مخازن مؤقتة مشتركة لتفادي ضغط جامع القمامة عند تكرار التحديد الذكي
let sharedVisited: Uint8Array | null = null;
let sharedQueueX: Int32Array | null = null;
let sharedQueueY: Int32Array | null = null;
let sharedMatched: Int32Array | null = null;

export function releaseRefineBgScratchBuffers(): void {
  sharedVisited = null;
  sharedQueueX = null;
  sharedQueueY = null;
  sharedMatched = null;
}

/**
 * الممحاة السحرية المطوّرة:
 * - تدعم التحديد المتصل (BFS) أو اللوني العام على كامل الصورة.
 * - تتجاهل النقر على المناطق الشفافة مسبقاً دون إضافة خطوة تراجع فارغة.
 * - تدعم تنعيم الحافة الملامسة بمقدار 1px لمنع التدرج الحاد.
 */
export function applyMagicEraser(
  target: PixelBuffer,
  original: PixelBuffer,
  startX: number,
  startY: number,
  options: MagicEraserOptions,
): MagicEraserResult {
  const { width, height, data } = target;
  if (width <= 0 || height <= 0) return { erasedCount: 0, dirtyRect: null };
  const size = width * height;
  if (data.length < size * 4 || original.data.length < size * 4) {
    return { erasedCount: 0, dirtyRect: null };
  }

  const startXInt = Math.floor(startX);
  const startYInt = Math.floor(startY);
  if (startXInt < 0 || startXInt >= width || startYInt < 0 || startYInt >= height) {
    return { erasedCount: 0, dirtyRect: null };
  }

  const startPixelIdx = startYInt * width + startXInt;
  const startOffset = startPixelIdx * 4;
  if (data[startOffset + 3] === 0) {
    return { erasedCount: 0, dirtyRect: null };
  }

  const tr = original.data[startOffset];
  const tg = original.data[startOffset + 1];
  const tb = original.data[startOffset + 2];

  const maxDist = clamp(options.tolerance, 1, 100) * 3;
  const featherDist = maxDist * 1.35;

  if (!sharedVisited || sharedVisited.length < size) {
    sharedVisited = new Uint8Array(size);
    sharedQueueX = new Int32Array(size);
    sharedQueueY = new Int32Array(size);
    sharedMatched = new Int32Array(size);
  } else {
    sharedVisited.fill(0, 0, size);
  }

  const visited = sharedVisited;
  const queueX = sharedQueueX!;
  const queueY = sharedQueueY!;
  const matched = sharedMatched!;

  let matchedCount = 0;
  let dirtyMinX = width;
  let dirtyMinY = height;
  let dirtyMaxX = -1;
  let dirtyMaxY = -1;

  if (options.contiguous) {
    let head = 0;
    let tail = 0;
    queueX[tail] = startXInt;
    queueY[tail] = startYInt;
    tail++;
    visited[startPixelIdx] = 1;

    const dx = [0, 0, 1, -1];
    const dy = [1, -1, 0, 0];

    while (head < tail) {
      const cx = queueX[head];
      const cy = queueY[head];
      head++;

      const pIdx = cy * width + cx;
      const offset = pIdx * 4;
      data[offset + 3] = 0;
      matched[matchedCount++] = pIdx;
      if (cx < dirtyMinX) dirtyMinX = cx;
      if (cy < dirtyMinY) dirtyMinY = cy;
      if (cx > dirtyMaxX) dirtyMaxX = cx;
      if (cy > dirtyMaxY) dirtyMaxY = cy;

      for (let i = 0; i < 4; i++) {
        const nx = cx + dx[i];
        const ny = cy + dy[i];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = ny * width + nx;
        if (visited[nIdx] !== 0) continue;
        visited[nIdx] = 1;

        const nOffset = nIdx * 4;
        if (data[nOffset + 3] === 0) continue;

        const pr = original.data[nOffset];
        const pg = original.data[nOffset + 1];
        const pb = original.data[nOffset + 2];
        const dist = Math.abs(pr - tr) + Math.abs(pg - tg) + Math.abs(pb - tb);
        if (dist <= maxDist) {
          queueX[tail] = nx;
          queueY[tail] = ny;
          tail++;
        }
      }
    }
  } else {
    for (let py = 0; py < height; py++) {
      for (let px = 0; px < width; px++) {
        const pIdx = py * width + px;
        const offset = pIdx * 4;
        if (data[offset + 3] === 0) continue;

        const pr = original.data[offset];
        const pg = original.data[offset + 1];
        const pb = original.data[offset + 2];
        const dist = Math.abs(pr - tr) + Math.abs(pg - tg) + Math.abs(pb - tb);
        if (dist <= maxDist) {
          data[offset + 3] = 0;
          visited[pIdx] = 1;
          matched[matchedCount++] = pIdx;
          if (px < dirtyMinX) dirtyMinX = px;
          if (py < dirtyMinY) dirtyMinY = py;
          if (px > dirtyMaxX) dirtyMaxX = px;
          if (py > dirtyMaxY) dirtyMaxY = py;
        }
      }
    }
  }

  if (options.featherEdge && matchedCount > 0) {
    const dx = [0, 0, 1, -1];
    const dy = [1, -1, 0, 0];
    const featherRange = Math.max(1, featherDist - maxDist);

    for (let m = 0; m < matchedCount; m++) {
      const pIdx = matched[m];
      const cx = pIdx % width;
      const cy = Math.floor(pIdx / width);

      for (let i = 0; i < 4; i++) {
        const nx = cx + dx[i];
        const ny = cy + dy[i];
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        const nIdx = ny * width + nx;
        const nOffset = nIdx * 4;
        const curA = data[nOffset + 3];
        if (curA === 0) continue;

        const pr = original.data[nOffset];
        const pg = original.data[nOffset + 1];
        const pb = original.data[nOffset + 2];
        const dist = Math.abs(pr - tr) + Math.abs(pg - tg) + Math.abs(pb - tb);
        if (dist > maxDist && dist <= featherDist) {
          const factor = clamp((dist - maxDist) / featherRange, 0.15, 1);
          const nextA = Math.min(curA, Math.round(curA * factor));
          if (nextA !== curA) {
            data[nOffset + 3] = nextA;
            if (nx < dirtyMinX) dirtyMinX = nx;
            if (ny < dirtyMinY) dirtyMinY = ny;
            if (nx > dirtyMaxX) dirtyMaxX = nx;
            if (ny > dirtyMaxY) dirtyMaxY = ny;
          }
        }
      }
    }
  }

  if (matchedCount === 0 || dirtyMaxX < dirtyMinX || dirtyMaxY < dirtyMinY) {
    return { erasedCount: 0, dirtyRect: null };
  }

  return {
    erasedCount: matchedCount,
    dirtyRect: {
      x: dirtyMinX,
      y: dirtyMinY,
      width: dirtyMaxX - dirtyMinX + 1,
      height: dirtyMaxY - dirtyMinY + 1,
    },
  };
}

/**
 * الحد الأقصى الديناميكي لسجل التراجع/الإعادة بحسب حجم البكسل بالبايت.
 */
export function getRefineHistoryLimit(byteLength: number): number {
  if (byteLength > 50_000_000) return 3;
  if (byteLength > 10_000_000) return 6;
  return 15;
}

/**
 * مكدس التراجع والإعادة وإعادة التعيين لأداة تعديل العزل.
 */
export class RefineHistoryStack {
  private initialSnapshot: Uint8ClampedArray;
  private snapshots: Uint8ClampedArray[];
  private index: number;
  private readonly maxStates: number;

  constructor(initialPixels: Uint8ClampedArray) {
    this.initialSnapshot = new Uint8ClampedArray(initialPixels);
    this.snapshots = [new Uint8ClampedArray(initialPixels)];
    this.index = 0;
    this.maxStates = getRefineHistoryLimit(initialPixels.byteLength);
  }

  get canUndo(): boolean {
    return this.index > 0;
  }

  get canRedo(): boolean {
    return this.index < this.snapshots.length - 1;
  }

  get isDirty(): boolean {
    if (this.snapshots.length === 0) return false;
    return this.index > 0 || !buffersMatch(this.snapshots[this.index], this.initialSnapshot);
  }

  push(pixels: Uint8ClampedArray): void {
    if (this.index < this.snapshots.length - 1) {
      this.snapshots = this.snapshots.slice(0, this.index + 1);
    }
    this.snapshots.push(new Uint8ClampedArray(pixels));
    this.index = this.snapshots.length - 1;
    while (this.snapshots.length > this.maxStates && this.index > 0) {
      this.snapshots.shift();
      this.index -= 1;
    }
  }

  undo(): Uint8ClampedArray | null {
    if (!this.canUndo) return null;
    this.index -= 1;
    return new Uint8ClampedArray(this.snapshots[this.index]);
  }

  redo(): Uint8ClampedArray | null {
    if (!this.canRedo) return null;
    this.index += 1;
    return new Uint8ClampedArray(this.snapshots[this.index]);
  }

  /**
   * يعيد الصورة لحالتها عند فتح الحوار مع تسجيل خطوة في التاريخ لتبقى قابلة للتراجع بـ Ctrl+Z.
   */
  resetToInitial(): Uint8ClampedArray | null {
    const current = this.snapshots[this.index];
    if (!current || buffersMatch(current, this.initialSnapshot)) {
      return null;
    }
    this.push(this.initialSnapshot);
    return new Uint8ClampedArray(this.initialSnapshot);
  }

  clear(): void {
    this.snapshots = [];
    this.initialSnapshot = new Uint8ClampedArray(0);
    this.index = 0;
  }
}
