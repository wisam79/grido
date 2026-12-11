import React, { useCallback, useMemo, useState } from 'react';

import { ShapeGlyph } from '@/components/editor/shapes/shape-glyph';
import { FluentEmptyState, FluentFilterChips, FluentTooltip } from '@/components/ui/blocks';
import { MagnifyingGlass, Shapes, X } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { useEditorStore } from '@/lib/editor-store';
import { SHAPE_CATEGORIES, shapesInCategory } from '@/lib/io/shape-catalog';

import { FreeformTextTab } from './freeform-text-tab';

import type { ShapeCatalogItem, ShapeCategoryId } from '@/lib/io/shape-catalog';

export interface FreeformElementsTabProps {
  category: 'shapes' | 'text';
}

type ShapeFilter = 'all' | ShapeCategoryId;

const FreeformShapesContent = React.memo(function FreeformShapesContent() {
  const addShapeElement = useEditorStore((state) => state.addShapeElement);
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<ShapeFilter>('all');

  const handleAddShape = useCallback(
    (item: ShapeCatalogItem) => {
      addShapeElement(item.kind, item.path, { aspect: item.aspect, defaults: item.defaults });
    },
    [addShapeElement],
  );

  const visibleGroups = useMemo(() => {
    const query = search.trim().toLowerCase();
    return SHAPE_CATEGORIES.filter(
      (group) => categoryFilter === 'all' || group.id === categoryFilter,
    )
      .map((group) => {
        const shapes = shapesInCategory(group.id).filter(
          (shape) => !query || shape.label.toLowerCase().includes(query),
        );
        return { group, shapes };
      })
      .filter((item) => item.shapes.length > 0);
  }, [categoryFilter, search]);

  return (
    <div
      data-testid="studio-elements-shapes"
      className="space-y-3 font-cairo motion-safe:animate-in motion-safe:fade-in duration-150"
      dir="rtl"
    >
      {/* بحث وتصفية فئات الأشكال */}
      <div className="space-y-1.5">
        <div className="relative">
          <MagnifyingGlass
            aria-hidden="true"
            className="w-3.5 h-3.5 text-muted-foreground absolute start-2.5 top-1/2 -translate-y-1/2 pointer-events-none"
          />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="ابحث عن شكل..."
            aria-label="ابحث عن شكل"
            className="h-8 ps-8 pe-7 text-xs rounded-md"
          />
          {search && (
            <button
              type="button"
              onClick={() => setSearch('')}
              aria-label="مسح البحث"
              className="coarse-touch-target absolute end-1 top-1/2 -translate-y-1/2 h-7 w-7 flex items-center justify-center rounded-sm text-muted-foreground hover:text-foreground cursor-pointer focus-visible:ring-2 focus-visible:ring-primary focus-visible:outline-none"
            >
              <X className="w-3 h-3" />
            </button>
          )}
        </div>
        <FluentFilterChips<ShapeFilter>
          value={categoryFilter}
          onChange={setCategoryFilter}
          ariaLabel="تصفية الأشكال"
          options={[
            { id: 'all', label: 'الكل' },
            ...SHAPE_CATEGORIES.map((cat) => ({ id: cat.id, label: cat.label })),
          ]}
        />
      </div>

      {/* كتالوج الأشكال الكامل بفئاته */}
      {visibleGroups.length === 0 ? (
        <FluentEmptyState
          icon={<Shapes className="w-7 h-7 text-muted-foreground" />}
          title="لا توجد أشكال مطابقة"
          description="جرّب كلمة بحث أخرى أو اختر «الكل»"
        />
      ) : (
        <div className="space-y-3">
          {visibleGroups.map(({ group, shapes }) => (
            <div key={group.id} className="space-y-1.5">
              <div className="px-1 flex items-center justify-between">
                <span className="text-control font-semibold text-foreground">{group.label}</span>
                <span className="text-mini font-mono text-muted-foreground font-semibold">
                  {shapes.length}
                </span>
              </div>

              <div className="grid grid-cols-3 gap-1.5">
                {shapes.map((shape) => (
                  <FluentTooltip key={shape.id} content={shape.label}>
                    <button
                      type="button"
                      data-testid={`element-add-shape-${shape.id}`}
                      onClick={() => handleAddShape(shape)}
                      aria-label={shape.label}
                      className="coarse-touch-target group flex items-center justify-center h-10 bg-card hover:bg-accent border border-border/70 hover:border-control-border rounded-md transition-colors duration-150 cursor-pointer focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none select-none"
                    >
                      <ShapeGlyph
                        kind={shape.kind}
                        path={shape.path}
                        sides={shape.defaults?.sides}
                        starPoints={shape.defaults?.starPoints}
                        doubleArrow={shape.defaults?.pointerAtBeginning === true}
                        className="w-5 h-5 shrink-0 text-muted-foreground group-hover:text-foreground transition-colors duration-150"
                      />
                    </button>
                  </FluentTooltip>
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
});

export const FreeformElementsTab = React.memo(function FreeformElementsTab({
  category: activeCategory,
}: FreeformElementsTabProps) {
  if (activeCategory === 'text') {
    return <FreeformTextTab />;
  }
  return <FreeformShapesContent />;
});
