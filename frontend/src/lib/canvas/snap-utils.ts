import type { CanvasElement } from '@/lib/store/types';

export interface SnapGuide {
  type: 'v' | 'h';
  coord: number; // 0 to 1 relative coordinate
}

export interface SnapResult {
  x: number;
  y: number;
  w: number;
  h: number;
  guides: SnapGuide[];
}

/**
 * Computes snapped coordinates (and active guides) for an element being dragged or resized.
 */
export interface SnapTarget {
  value: number;
  origin: string;
}

/** نتيجة محاذاة محور واحد إلى أقرب خط شبكي — O(1) بلا مسح خطي */
export interface GridSnapAxis {
  /** قيمة المحاذاة (خط الشبكة المطلق في فضاء 0-1) أو null إذا لم تكن ضمن العتبة */
  snappedTo: number | null;
}

/**
 * 🧲 محاذاة قيمة إلى أقرب خط شبكي — O(1) رياضية مباشرة بدل حشر مئات الخطوط
 * في مصفوفات البحث الخطي (كان يفحص 600 هدف × 60 مرة/ثانية أثناء السحب).
 * القيم كلها نسبية (0-1) كسائر أهداف المحاذاة في هذا الملف.
 */
export function snapToGridAxis(value: number, gridStep: number, threshold: number): GridSnapAxis {
  if (gridStep <= 0) return { snappedTo: null };
  const k = Math.round(value / gridStep);
  const snapped = k * gridStep;
  return Math.abs(snapped - value) <= threshold ? { snappedTo: snapped } : { snappedTo: null };
}

/** خيارات محاذاة الشبكة الرياضية O(1) — تُحسب لكل حافة بدل حقن الخطوط في المصفوفات */
export interface GridSnapOptions {
  /** خطوة الشبكة النسبية على المحور X (gridSize/canvasWidth) — 0 يعني معطلة */
  stepX: number;
  /** خطوة الشبكة النسبية على المحور Y (gridSize/canvasHeight) */
  stepY: number;
}

interface IndexedSnapTarget {
  value: number;
  order: number;
}

interface AxisSnapIndex {
  entries: IndexedSnapTarget[];
  /** Range-minimum tree in coordinate order, keyed by original target order. */
  firstByRange: IndexedSnapTarget[];
}

export interface DragSnapIndex {
  v: AxisSnapIndex;
  h: AxisSnapIndex;
  grid?: GridSnapOptions;
}

function buildAxisSnapIndex(targets: readonly SnapTarget[]): AxisSnapIndex {
  const entries: IndexedSnapTarget[] = [];
  const seen = new Set<number>();
  for (const [order, { value }] of targets.entries()) {
    if (!Number.isFinite(value) || seen.has(value)) continue;
    seen.add(value);
    entries.push({ value, order });
  }
  entries.sort((a, b) => a.value - b.value);

  const firstByRange = new Array<IndexedSnapTarget>(entries.length * 2);
  for (let i = 0; i < entries.length; i++) firstByRange[entries.length + i] = entries[i];
  for (let i = entries.length - 1; i > 0; i--) {
    const left = firstByRange[i * 2];
    const right = firstByRange[i * 2 + 1];
    firstByRange[i] = left.order < right.order ? left : right;
  }
  return { entries, firstByRange };
}

export function buildDragSnapIndex(
  vTargets: readonly SnapTarget[],
  hTargets: readonly SnapTarget[],
  grid?: GridSnapOptions,
): DragSnapIndex {
  return { v: buildAxisSnapIndex(vTargets), h: buildAxisSnapIndex(hTargets), grid };
}

function lowerBound(start: number, end: number, predicate: (index: number) => boolean): number {
  while (start < end) {
    const mid = Math.floor((start + end) / 2);
    if (predicate(mid)) end = mid;
    else start = mid + 1;
  }
  return start;
}

function findNearestTarget(
  { entries, firstByRange }: AxisSnapIndex,
  edge: number,
  maxDiff: number,
): IndexedSnapTarget | undefined {
  if (!Number.isFinite(edge)) return;
  const split = lowerBound(0, entries.length, (i) => entries[i].value >= edge);
  const left = entries[split - 1];
  const right = entries[split];
  const leftDiff = left ? edge - left.value : Infinity;
  const rightDiff = right ? right.value - edge : Infinity;
  const diff = Math.min(leftDiff, rightDiff);
  if (!Number.isFinite(diff) || !(diff <= maxDiff)) return;

  // Normally only the two neighbors can tie. Rounded subtraction can also make
  // distinct coordinates on one side equally close; find their range and take
  // the first source target without scanning the tied entries.
  const start =
    leftDiff !== diff
      ? split
      : split > 1 && edge - entries[split - 2].value === diff
        ? lowerBound(0, split, (i) => edge - entries[i].value <= diff)
        : split - 1;
  const end =
    rightDiff !== diff
      ? split
      : split + 1 < entries.length && entries[split + 1].value - edge === diff
        ? lowerBound(split, entries.length, (i) => entries[i].value - edge > diff)
        : split + 1;

  let first = entries[start];
  if (end === start + 1) return first;
  for (let l = start + entries.length, r = end + entries.length; l < r;) {
    if (l % 2 === 1) {
      const entry = firstByRange[l++];
      if (entry.order < first.order) first = entry;
    }
    if (r % 2 === 1) {
      const entry = firstByRange[--r];
      if (entry.order < first.order) first = entry;
    }
    l = Math.floor(l / 2);
    r = Math.floor(r / 2);
  }
  return first;
}

function getMoveAxisSnap(
  position: number,
  size: number,
  targets: SnapTarget[] | AxisSnapIndex,
  threshold: number,
  step = 0,
) {
  const offsets = [0, size / 2, size];
  const edges = [position, position + offsets[1], position + size];
  let bestDiff = threshold;
  let bestCoord = -1;
  let snapped = position;

  // Grid competes first, in edge order, and wins ties against static targets.
  if (step > 0) {
    for (let i = 0; i < edges.length; i++) {
      const line = Math.round(edges[i] / step) * step;
      const diff = Math.abs(edges[i] - line);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestCoord = line;
        snapped = line - offsets[i];
      }
    }
  }

  if (Array.isArray(targets)) {
    for (const { value } of targets) {
      for (let i = 0; i < edges.length; i++) {
        const diff = Math.abs(edges[i] - value);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestCoord = value;
          snapped = value - offsets[i];
        }
      }
    }
  } else {
    let bestOrder = -1;
    for (let i = 0; i < edges.length; i++) {
      const target = findNearestTarget(targets, edges[i], bestDiff);
      if (!target) continue;
      const diff = Math.abs(edges[i] - target.value);
      // The old scan visited targets first, then their start/center/end edges.
      // Visiting edges in order preserves the secondary tie-breaker here.
      if (diff < bestDiff || (diff === bestDiff && target.order < bestOrder)) {
        bestDiff = diff;
        bestOrder = target.order;
        bestCoord = target.value;
        snapped = target.value - offsets[i];
      }
    }
  }
  return { position: snapped, coord: bestCoord };
}

function getMoveSnapPositions(
  x: number,
  y: number,
  w: number,
  h: number,
  vTargets: SnapTarget[] | AxisSnapIndex,
  hTargets: SnapTarget[] | AxisSnapIndex,
  thresholdX: number,
  thresholdY: number,
  grid?: GridSnapOptions,
): SnapResult {
  const v = getMoveAxisSnap(x, w, vTargets, thresholdX, grid?.stepX);
  const hAxis = getMoveAxisSnap(y, h, hTargets, thresholdY, grid?.stepY);
  const guides: SnapGuide[] = [];
  if (v.coord !== -1) guides.push({ type: 'v', coord: v.coord });
  if (hAxis.coord !== -1) guides.push({ type: 'h', coord: hAxis.coord });
  return { x: v.position, y: hAxis.position, w, h, guides };
}

/** Query the gesture's static targets in O(log n) per edge. */
export function getDragSnapPositions(
  x: number,
  y: number,
  w: number,
  h: number,
  index: DragSnapIndex,
  thresholdX: number,
  thresholdY: number,
): SnapResult {
  return getMoveSnapPositions(x, y, w, h, index.v, index.h, thresholdX, thresholdY, index.grid);
}

export function getSnapPositionsWithTargets(
  x: number,
  y: number,
  w: number,
  h: number,
  vTargets: SnapTarget[],
  hTargets: SnapTarget[],
  thresholdX: number,
  thresholdY: number,
  resizeHandle: string | null = null,
  grid?: GridSnapOptions,
): SnapResult {
  const guides: SnapGuide[] = [];
  let snappedX = x;
  let snappedY = y;
  let snappedW = w;
  let snappedH = h;

  if (!resizeHandle) {
    return getMoveSnapPositions(x, y, w, h, vTargets, hTargets, thresholdX, thresholdY, grid);
  }
  // Snapping logic when RESIZING
  else {
    const handle = resizeHandle.toLowerCase();

    // East side handles (e, ne, se) change width
    if (handle.includes('e')) {
      let minDiffX = thresholdX;
      let bestVTarget = -1;
      const rightX = x + w;

      if (grid && grid.stepX > 0) {
        const k = Math.round(rightX / grid.stepX);
        const line = k * grid.stepX;
        const diff = Math.abs(rightX - line);
        if (diff < minDiffX) {
          minDiffX = diff;
          snappedW = Math.max(0.05, line - x);
          bestVTarget = line;
        }
      }
      for (const target of vTargets) {
        const diff = Math.abs(rightX - target.value);
        if (diff < minDiffX) {
          minDiffX = diff;
          snappedW = Math.max(0.05, target.value - x);
          bestVTarget = target.value;
        }
      }
      if (bestVTarget !== -1) guides.push({ type: 'v', coord: bestVTarget });
    }
    // West side handles (w, nw, sw) change x and width
    else if (handle.includes('w')) {
      let minDiffX = thresholdX;
      let bestVTarget = -1;
      const rightX = x + w;

      if (grid && grid.stepX > 0) {
        const k = Math.round(x / grid.stepX);
        const line = k * grid.stepX;
        const diff = Math.abs(x - line);
        if (diff < minDiffX) {
          minDiffX = diff;
          snappedX = line;
          snappedW = Math.max(0.05, rightX - line);
          bestVTarget = line;
        }
      }
      for (const target of vTargets) {
        const diff = Math.abs(x - target.value);
        if (diff < minDiffX) {
          minDiffX = diff;
          snappedX = target.value;
          snappedW = Math.max(0.05, rightX - target.value);
          bestVTarget = target.value;
        }
      }
      if (bestVTarget !== -1) guides.push({ type: 'v', coord: bestVTarget });
    }

    // South side handles (s, se, sw) change height
    if (handle.includes('s')) {
      let minDiffY = thresholdY;
      let bestHTarget = -1;
      const bottomY = y + h;

      if (grid && grid.stepY > 0) {
        const k = Math.round(bottomY / grid.stepY);
        const line = k * grid.stepY;
        const diff = Math.abs(bottomY - line);
        if (diff < minDiffY) {
          minDiffY = diff;
          snappedH = Math.max(0.05, line - y);
          bestHTarget = line;
        }
      }
      for (const target of hTargets) {
        const diff = Math.abs(bottomY - target.value);
        if (diff < minDiffY) {
          minDiffY = diff;
          snappedH = Math.max(0.05, target.value - y);
          bestHTarget = target.value;
        }
      }
      if (bestHTarget !== -1) guides.push({ type: 'h', coord: bestHTarget });
    }
    // North side handles (n, nw, ne) change y and height
    else if (handle.includes('n')) {
      let minDiffY = thresholdY;
      let bestHTarget = -1;
      const bottomY = y + h;

      if (grid && grid.stepY > 0) {
        const k = Math.round(y / grid.stepY);
        const line = k * grid.stepY;
        const diff = Math.abs(y - line);
        if (diff < minDiffY) {
          minDiffY = diff;
          snappedY = line;
          snappedH = Math.max(0.05, bottomY - line);
          bestHTarget = line;
        }
      }
      for (const target of hTargets) {
        const diff = Math.abs(y - target.value);
        if (diff < minDiffY) {
          minDiffY = diff;
          snappedY = target.value;
          snappedH = Math.max(0.05, bottomY - target.value);
          bestHTarget = target.value;
        }
      }
      if (bestHTarget !== -1) guides.push({ type: 'h', coord: bestHTarget });
    }
  }

  return {
    x: snappedX,
    y: snappedY,
    w: snappedW,
    h: snappedH,
    guides,
  };
}

export function getSnapPositions(
  dragId: string,
  x: number,
  y: number,
  w: number,
  h: number,
  elements: CanvasElement[],
  thresholdX: number,
  thresholdY: number,
  resizeHandle: string | null = null,
): SnapResult {
  const vTargets: SnapTarget[] = [
    { value: 0, origin: 'canvas' },
    { value: 0.5, origin: 'canvas' },
    { value: 1, origin: 'canvas' },
  ];
  const hTargets: SnapTarget[] = [
    { value: 0, origin: 'canvas' },
    { value: 0.5, origin: 'canvas' },
    { value: 1, origin: 'canvas' },
  ];

  for (const el of elements) {
    if (el.id === dragId) continue;
    vTargets.push({ value: el.x, origin: 'element' });
    vTargets.push({ value: el.x + el.width / 2, origin: 'element' });
    vTargets.push({ value: el.x + el.width, origin: 'element' });
    hTargets.push({ value: el.y, origin: 'element' });
    hTargets.push({ value: el.y + el.height / 2, origin: 'element' });
    hTargets.push({ value: el.y + el.height, origin: 'element' });
  }

  return getSnapPositionsWithTargets(
    x,
    y,
    w,
    h,
    vTargets,
    hTargets,
    thresholdX,
    thresholdY,
    resizeHandle,
  );
}
