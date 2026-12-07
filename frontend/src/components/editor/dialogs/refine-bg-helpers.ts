import { Eraser, Hand, PaintBrush, PaintBucket, Sparkle } from '@/components/ui/icons';
import {
  previewBlack,
  previewBlue,
  previewChecker,
  previewOverlayMask,
  previewWhite,
} from '@/lib/canvas/canvas-colors';

import type { RefinePreviewBg, RefineTool } from '@/lib/canvas/refine-bg-engine';

export const BRUSH_MIN = 4;
export const BRUSH_MAX = 150;

export const REFINE_TOOL_ITEMS: {
  id: RefineTool;
  label: string;
  shortcut: string;
  icon: typeof Eraser;
}[] = [
  { id: 'erase', label: 'ممحاة', shortcut: 'E', icon: Eraser },
  { id: 'restore', label: 'استرجاع', shortcut: 'R', icon: PaintBrush },
  { id: 'defringe', label: 'تشذيب الحواف', shortcut: 'D', icon: PaintBucket },
  { id: 'magic', label: 'تحديد ذكي', shortcut: 'W', icon: Sparkle },
  { id: 'pan', label: 'تحريك', shortcut: 'H', icon: Hand },
];

export const KEY_TO_REFINE_TOOL: Record<string, RefineTool> = {
  e: 'erase',
  r: 'restore',
  d: 'defringe',
  w: 'magic',
  h: 'pan',
};

export function isEditableTextTarget(target: HTMLElement | null): boolean {
  return (
    target?.tagName === 'INPUT' ||
    target?.tagName === 'TEXTAREA' ||
    target?.tagName === 'SELECT' ||
    Boolean(target?.isContentEditable)
  );
}

export function isInteractiveTarget(target: HTMLElement | null): boolean {
  return (
    isEditableTextTarget(target) ||
    Boolean(target?.closest?.('button, a, [role="combobox"], [role="slider"], [role="switch"]'))
  );
}

export function getRefinePreviewBgOptions(): {
  id: RefinePreviewBg;
  label: string;
  bg: string;
}[] {
  return [
    {
      id: 'checker',
      label: 'شفاف',
      bg: `repeating-conic-gradient(${previewChecker()} 0% 25%, transparent 0% 50%)`,
    },
    { id: 'white', label: 'أبيض', bg: previewWhite() },
    { id: 'black', label: 'أسود', bg: previewBlack() },
    { id: 'blue', label: 'أزرق', bg: previewBlue() },
    { id: 'overlay', label: 'قناع أحمر', bg: previewOverlayMask() },
  ];
}
