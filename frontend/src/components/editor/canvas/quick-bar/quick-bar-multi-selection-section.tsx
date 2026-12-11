import React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/huge-icon';
import { Stack, ArrowsHorizontal, ArrowsVertical, ShapeIntersect } from '@/components/ui/icons';
import { Separator } from '@/components/ui/separator';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { useImageShapeMaskAction } from '@/hooks/use-image-shape-mask-action';
import { getImageShapePair } from '@/lib/canvas/image-shape-fill';
import { useEditorStore } from '@/lib/editor-store';

/**
 * QuickBarMultiSelectionSection — قسم التحديد المتعدد في الشريط السريع العائم.
 *
 * 🧭 خفيف ومحدد: يعرض عدد العناصر وإجراءات السياق المشتركة (قنّع بالشكل عند تحديد
 * صورة + شكل صالح، والتوزيع المتساوي عند 3 عناصر حرة فأكثر).
 * أما المحاذاة والتجميع والحذف فموطنها شريط الأدوات العلوي.
 */
interface QuickBarMultiSelectionSectionProps {
  selectedIds: string[];
  tooltipSide?: 'top' | 'bottom';
}

export const QuickBarMultiSelectionSection = React.memo(function QuickBarMultiSelectionSection({
  selectedIds,
  tooltipSide = 'bottom',
}: QuickBarMultiSelectionSectionProps) {
  const { mode, elements, distributeSelectedElements } = useEditorStore(
    useShallow((s) => ({
      mode: s.mode,
      elements: s.elements,
      distributeSelectedElements: s.distributeSelectedElements,
    })),
  );
  const canMaskWithShape = mode === 'single' && Boolean(getImageShapePair(elements, selectedIds));
  const canDistribute = mode === 'single' && selectedIds.length >= 3;
  const hasActions = canMaskWithShape || canDistribute;
  const { isMasking, triggerMaskImageWithShape } = useImageShapeMaskAction();

  return (
    <>
      {/* عداد التحديد */}
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            aria-label={`${selectedIds.length} عناصر محددة`}
            className="flex h-7 px-1.5 items-center gap-1 text-mini font-mono font-bold tabular-nums text-primary cursor-default"
          >
            <Stack className="w-3.5 h-3.5 shrink-0" weight="regular" />
            <span>{selectedIds.length}</span>
          </span>
        </TooltipTrigger>
        <TooltipContent side={tooltipSide}>{selectedIds.length} عناصر محددة</TooltipContent>
      </Tooltip>

      {hasActions && <Separator orientation="vertical" className="h-3 bg-border/40" />}

      {canMaskWithShape && (
        <Tooltip>
          <TooltipTrigger asChild>
            <Button
              variant="ghost"
              size="sm"
              disabled={isMasking}
              onClick={() => void triggerMaskImageWithShape()}
              aria-label="قنّع بالشكل"
              className="coarse-touch-target h-7 w-7 p-0 rounded-md text-primary hover:bg-primary/10"
            >
              {isMasking ? (
                <Spinner className="w-3.5 h-3.5 text-primary" size={14} />
              ) : (
                <ShapeIntersect className="w-3.5 h-3.5" weight="bold" />
              )}
            </Button>
          </TooltipTrigger>
          <TooltipContent side={tooltipSide}>قنّع الصورة بهذا الشكل</TooltipContent>
        </Tooltip>
      )}

      {/* التوزيع المتساوي للعناصر الحرة فقط؛ هندسة خانات الكولاج مترابطة */}
      {canDistribute && (
        <>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => distributeSelectedElements('horizontal')}
                aria-label="توزيع أفقي"
                className="coarse-touch-target h-7 w-7 p-0 rounded-md hover:bg-accent text-muted-foreground hover:text-foreground"
              >
                <ArrowsHorizontal className="w-3.5 h-3.5" weight="bold" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side={tooltipSide}>توزيع أفقي</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => distributeSelectedElements('vertical')}
                aria-label="توزيع عمودي"
                className="coarse-touch-target h-7 w-7 p-0 rounded-md hover:bg-accent text-muted-foreground hover:text-foreground"
              >
                <ArrowsVertical className="w-3.5 h-3.5" weight="bold" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side={tooltipSide}>توزيع عمودي</TooltipContent>
          </Tooltip>
        </>
      )}
    </>
  );
});
