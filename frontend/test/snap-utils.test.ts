import { describe, it, expect } from 'vitest';

import {
  buildDragSnapIndex,
  getDragSnapPositions,
  getSnapPositions,
  getSnapPositionsWithTargets,
} from '../src/lib/canvas/snap-utils';

const targetsAt = (...values: number[]) => values.map((value) => ({ value, origin: 'element' }));

describe('indexed drag snapping', () => {
  it('matches the linear move scan across a dense, unsorted scene with and without grid', () => {
    const vTargets = targetsAt(NaN, -1, 0, 0.5, 1, Infinity);
    const hTargets = targetsAt(0, 0.5, 1);
    for (let i = 0; i < 311; i++) {
      vTargets.push({ value: ((i * 157) % 307) / 256 - 0.125, origin: 'element' });
      hTargets.push({ value: ((i * 89) % 283) / 256 - 0.125, origin: 'user-guide' });
    }
    for (const grid of [undefined, { stepX: 0.0625, stepY: 0.09375 }]) {
      const index = buildDragSnapIndex(vTargets, hTargets, grid);
      for (let i = 0; i < 200; i++) {
        const x = ((i * 37) % 199) / 137 - 0.25;
        const y = ((i * 53) % 197) / 143 - 0.25;
        const w = (i % 17) / 97;
        const h = (i % 11) / 83;
        expect(getDragSnapPositions(x, y, w, h, index, 0.008, 0.005)).toEqual(
          getSnapPositionsWithTargets(x, y, w, h, vTargets, hTargets, 0.008, 0.005, null, grid),
        );
      }
    }
  });

  it('breaks ties by original target order before edge order and emits vertical then horizontal', () => {
    // The earlier X target hits the right edge; the later target hits the left.
    // On Y the same target is equidistant from the top and center.
    const index = buildDragSnapIndex(targetsAt(0.625, 0.125), targetsAt(0.375));
    expect(getDragSnapPositions(0.125, 0.25, 0.5, 0.5, index, 0.25, 0.25)).toEqual({
      x: 0.125,
      y: 0.375,
      w: 0.5,
      h: 0.5,
      guides: [
        { type: 'v', coord: 0.625 },
        { type: 'h', coord: 0.375 },
      ],
    });

    const equidistant = buildDragSnapIndex(targetsAt(0.625, 0.375, 0.625), []);
    expect(getDragSnapPositions(0.5, 0.5, 0, 0, equidistant, 0.25, 0.25).x).toBe(0.625);
  });

  it('keeps the first target when multiple distances on the same side round to a tie', () => {
    const nearZero = targetsAt(0, Number.MIN_VALUE, Number.EPSILON / 16, 2);
    const index = buildDragSnapIndex(nearZero, [], undefined);
    expect(getDragSnapPositions(0.5, 0.5, 0, 0, index, 0.75, 0.75).guides).toEqual([
      { type: 'v', coord: 0 },
    ]);
  });

  it('lets grid win ties, lets closer targets win, and keeps the threshold exclusive', () => {
    const index = buildDragSnapIndex(targetsAt(0), targetsAt(0.1875), { stepX: 0.25, stepY: 0.25 });
    const result = getDragSnapPositions(0.125, 0.125, 0.5, 0, index, 0.25, 0.25);
    expect(result).toEqual({
      x: 0.25,
      y: 0.1875,
      w: 0.5,
      h: 0,
      guides: [
        { type: 'v', coord: 0.25 },
        { type: 'h', coord: 0.1875 },
      ],
    });
    expect(getDragSnapPositions(0.125, 0.125, 0.5, 0, index, 0.125, 0.0625)).toEqual({
      x: 0.125,
      y: 0.125,
      w: 0.5,
      h: 0,
      guides: [],
    });
  });
});

describe('snap-utils - Magnetic Alignment (Snap to Grid/Guides) Tests', () => {
  const vTargets = [
    { value: 0.5, origin: 'canvas' }, // Canvas center
    { value: 0.2, origin: 'element' }, // Left edge of another element
  ];

  const hTargets = [
    { value: 0.5, origin: 'canvas' }, // Canvas center
    { value: 0.3, origin: 'element' }, // Top edge of another element
  ];

  it('should snap when close to a target coordinate within thresholds', () => {
    // When moving: input x = 0.199, threshold = 0.01. Target = 0.2
    const result = getSnapPositionsWithTargets(
      0.199,
      0.1,
      0.1,
      0.1,
      vTargets,
      hTargets,
      0.01,
      0.01,
    );
    expect(result.x).toBe(0.2); // Snapped to 0.2
    expect(result.guides).toContainEqual({ type: 'v', coord: 0.2 });
  });

  it('should not snap when difference exceeds threshold', () => {
    // When moving: input x = 0.18, threshold = 0.01. Target = 0.2
    const result = getSnapPositionsWithTargets(0.18, 0.1, 0.1, 0.1, vTargets, hTargets, 0.01, 0.01);
    expect(result.x).toBe(0.18); // Unchanged
    expect(result.guides.length).toBe(0);
  });

  it('should support snapping center of the dragged element to vertical targets', () => {
    // Dragged center is at x + w/2 = 0.45 + 0.1/2 = 0.5. Target = 0.5
    const result = getSnapPositionsWithTargets(
      0.451,
      0.1,
      0.1,
      0.1,
      vTargets,
      hTargets,
      0.01,
      0.01,
    );
    expect(result.x).toBe(0.45); // Snapped so center is exactly 0.5
    expect(result.guides).toContainEqual({ type: 'v', coord: 0.5 });
  });

  it('should snap right edge when resizing east (e)', () => {
    // Resize handle = "e". Initial x = 0.1, w = 0.099. Right edge x+w = 0.199. Target = 0.2
    const result = getSnapPositionsWithTargets(
      0.1,
      0.1,
      0.099,
      0.1,
      vTargets,
      hTargets,
      0.01,
      0.01,
      'e',
    );
    expect(result.w).toBe(0.1); // Snapped width (target 0.2 - x 0.1)
    expect(result.guides).toContainEqual({ type: 'v', coord: 0.2 });
  });

  it('should snap to canvas boundary edges (0, 1) and center (0.5)', () => {
    // Near left edge (0)
    const leftRes = getSnapPositions('el1', 0.003, 0.1, 0.1, 0.1, [], 0.01, 0.01);
    expect(leftRes.x).toBe(0);
    expect(leftRes.guides).toContainEqual({ type: 'v', coord: 0 });

    // Near right edge (1) with width 0.2: x should snap to 0.8
    const rightRes = getSnapPositions('el1', 0.798, 0.1, 0.2, 0.1, [], 0.01, 0.01);
    expect(rightRes.x).toBe(0.8);
    expect(rightRes.guides).toContainEqual({ type: 'v', coord: 1 });

    // Near top edge (0)
    const topRes = getSnapPositions('el1', 0.1, 0.004, 0.1, 0.1, [], 0.01, 0.01);
    expect(topRes.y).toBe(0);
    expect(topRes.guides).toContainEqual({ type: 'h', coord: 0 });

    // Near bottom edge (1) with height 0.15: y should snap to 0.85
    const bottomRes = getSnapPositions('el1', 0.1, 0.848, 0.1, 0.15, [], 0.01, 0.01);
    expect(bottomRes.y).toBe(0.85);
    expect(bottomRes.guides).toContainEqual({ type: 'h', coord: 1 });
  });

  it('should snap when resizing west (w), north (n), and south (s)', () => {
    // Resize west: handle = "w". Left edge should snap to 0.2
    const westRes = getSnapPositionsWithTargets(
      0.198,
      0.1,
      0.3,
      0.3,
      vTargets,
      hTargets,
      0.01,
      0.01,
      'w',
    );
    expect(westRes.x).toBeCloseTo(0.2, 5);
    expect(westRes.guides).toContainEqual({ type: 'v', coord: 0.2 });

    // Resize south: handle = "s". Bottom edge (y + h = 0.1 + 0.198 = 0.298) should snap to 0.3
    const southRes = getSnapPositionsWithTargets(
      0.1,
      0.1,
      0.3,
      0.198,
      vTargets,
      hTargets,
      0.01,
      0.01,
      's',
    );
    expect(southRes.h).toBeCloseTo(0.2, 5);
    expect(southRes.guides).toContainEqual({ type: 'h', coord: 0.3 });

    // Resize north: handle = "n". Top edge should snap to 0.3
    const northRes = getSnapPositionsWithTargets(
      0.1,
      0.298,
      0.3,
      0.3,
      vTargets,
      hTargets,
      0.01,
      0.01,
      'n',
    );
    expect(northRes.y).toBeCloseTo(0.3, 5);
    expect(northRes.guides).toContainEqual({ type: 'h', coord: 0.3 });
  });
});
