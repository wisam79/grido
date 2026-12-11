import React from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Check,
  Trash,
  Eye,
  EyeSlash,
  LockSimple,
  LockSimpleOpen,
  Ruler,
} from '@/components/ui/icons';

import { HorizontalRuler, VerticalRuler } from './ruler';

import type { RulerUnit, SelectionBoundsProjection } from './ruler';

export interface ViewportFixedRulersProps {
  showRuler: boolean;
  printMode: boolean;
  viewportWidth: number;
  viewportHeight: number;
  originX: number;
  originY: number;
  displayW: number;
  displayH: number;
  widthMM: number;
  heightMM: number;
  canvasPxW: number;
  canvasPxH: number;
  rulerUnit: RulerUnit;
  marginPxX?: number;
  marginPxY?: number;
  hSelectionBounds?: SelectionBoundsProjection | null;
  vSelectionBounds?: SelectionBoundsProjection | null;
  onChangeRulerUnit: (unit: RulerUnit) => void;
  onStartDragHGuide?: (e: React.PointerEvent<SVGSVGElement>) => void;
  onStartDragVGuide?: (e: React.PointerEvent<SVGSVGElement>) => void;
  onClearGuides?: () => void;
  hasGuides?: boolean;
  showUserGuides?: boolean;
  onToggleShowGuides?: () => void;
  lockUserGuides?: boolean;
  onToggleLockGuides?: () => void;
}

const RULER_UNITS: { id: RulerUnit; label: string; sub: string }[] = [
  { id: 'mm', label: 'مليمتر (mm)', sub: 'قياسي لصور الهوية والجوازات' },
  { id: 'cm', label: 'سنتيمتر (cm)', sub: 'للطباعة والبوسترات' },
  { id: 'in', label: 'بوصة (in)', sub: 'إنش - معايير الطباعة الدولية' },
  { id: 'px', label: 'بكسل (px)', sub: 'بكسلات الشاشة الرقمية' },
];

export const ViewportFixedRulersHeader = React.memo(function ViewportFixedRulersHeader({
  showRuler,
  printMode,
  viewportWidth,
  originX,
  displayW,
  widthMM,
  canvasPxW,
  rulerUnit,
  marginPxX = 0,
  hSelectionBounds,
  onChangeRulerUnit,
  onStartDragHGuide,
  onClearGuides,
  hasGuides,
  showUserGuides,
  onToggleShowGuides,
  lockUserGuides,
  onToggleLockGuides,
}: Omit<
  ViewportFixedRulersProps,
  | 'viewportHeight'
  | 'originY'
  | 'displayH'
  | 'heightMM'
  | 'canvasPxH'
  | 'onStartDragVGuide'
  | 'marginPxY'
  | 'vSelectionBounds'
>) {
  if (!showRuler || printMode) return null;

  // ltr-island: قياسات وتدريجات المسطرة الهندسية تُعرض من اليسار لليمين لمطابقة إحداثيات كانفس Konva
  return (
    <div
      className="flex h-[20px] w-full bg-ruler-surface border-b border-ruler-border z-(--z-ruler) shrink-0 select-none"
      dir="ltr"
    >
      {/* 🧭 مربع الزاوية القياسي بنمط Figma / Photoshop (Unit & Origin Box - 20x20px) */}
      <div className="w-[20px] h-[20px] shrink-0 flex items-center justify-center">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              title="وحدة القياس وإدارة الخطوط الإرشادية"
              aria-label="خيارات وحدة قياس المسطرة"
              className="w-[20px] h-[20px] shrink-0 bg-ruler-corner hover:bg-ruler-corner-hover border-r border-ruler-border flex items-center justify-center select-none z-(--z-ruler) cursor-pointer transition-colors group focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none relative /* ltr-island */"
            >
              <span className="text-2xs font-bold text-primary font-mono leading-none tracking-tighter uppercase">
                {rulerUnit}
              </span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="start"
            className="w-56 font-cairo text-xs z-(--z-menu) rounded-lg backdrop-blur-xl fluent-acrylic fluent-specular shadow-fluent-16"
          >
            <div dir="rtl">
              <DropdownMenuLabel className="text-micro text-muted-foreground font-bold flex items-center justify-between">
                <span className="flex items-center gap-1.5">
                  <Ruler className="w-3.5 h-3.5 text-primary shrink-0" weight="regular" />
                  <span>وحدة قياس المسطرة</span>
                </span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              {RULER_UNITS.map((u) => {
                const isSelected = rulerUnit === u.id;
                return (
                  <DropdownMenuItem
                    key={u.id}
                    onClick={() => onChangeRulerUnit(u.id)}
                    className="flex items-center justify-between cursor-pointer py-1.5 font-semibold group"
                  >
                    <div className="flex flex-col">
                      <div className="flex items-center gap-1.5">
                        <span className="font-mono text-xs text-primary font-bold">{u.id}</span>
                        <span className="text-xs">{u.label}</span>
                      </div>
                      <span className="text-micro text-muted-foreground font-normal">{u.sub}</span>
                    </div>
                    {isSelected && (
                      <Check className="w-3.5 h-3.5 text-primary shrink-0" weight="bold" />
                    )}
                  </DropdownMenuItem>
                );
              })}

              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-micro text-muted-foreground font-bold">
                الخطوط الإرشادية
              </DropdownMenuLabel>

              {onToggleShowGuides && (
                <DropdownMenuItem
                  onClick={onToggleShowGuides}
                  className="flex items-center justify-between cursor-pointer py-1.5 font-semibold text-xs"
                >
                  <div className="flex items-center gap-2">
                    {showUserGuides ? (
                      <EyeSlash
                        className="w-3.5 h-3.5 text-muted-foreground shrink-0"
                        weight="fill"
                      />
                    ) : (
                      <Eye
                        className="w-3.5 h-3.5 text-muted-foreground shrink-0"
                        weight="regular"
                      />
                    )}
                    <span>
                      {showUserGuides ? 'إخفاء الخطوط الإرشادية' : 'إظهار الخطوط الإرشادية'}
                    </span>
                  </div>
                  <span className="text-micro text-muted-foreground/70 font-mono">Ctrl+;</span>
                </DropdownMenuItem>
              )}

              {hasGuides && onToggleLockGuides && (
                <DropdownMenuItem
                  onClick={onToggleLockGuides}
                  className="flex items-center gap-2 cursor-pointer py-1.5 font-semibold text-xs"
                >
                  {lockUserGuides ? (
                    <LockSimpleOpen
                      className="w-3.5 h-3.5 text-muted-foreground shrink-0"
                      weight="regular"
                    />
                  ) : (
                    <LockSimple
                      className="w-3.5 h-3.5 text-muted-foreground shrink-0"
                      weight="fill"
                    />
                  )}
                  <span>
                    {lockUserGuides ? 'إلغاء قفل الخطوط الإرشادية' : 'قفل الخطوط الإرشادية'}
                  </span>
                </DropdownMenuItem>
              )}

              {hasGuides && onClearGuides && (
                <DropdownMenuItem
                  onClick={onClearGuides}
                  className="flex items-center gap-2 cursor-pointer py-1.5 font-semibold text-destructive hover:bg-destructive/10 text-xs"
                >
                  <Trash className="w-3.5 h-3.5 shrink-0" weight="regular" />
                  <span>مسح كافة الخطوط الإرشادية</span>
                </DropdownMenuItem>
              )}
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>

      <div className="flex-1 overflow-hidden relative">
        <HorizontalRuler
          viewportWidth={viewportWidth}
          originX={originX}
          displayW={displayW}
          mmWidth={widthMM}
          pxWidth={canvasPxW}
          unit={rulerUnit}
          marginPx={marginPxX}
          selectionBounds={hSelectionBounds}
          onPointerDown={lockUserGuides ? undefined : onStartDragHGuide}
          guidesLocked={lockUserGuides}
        />
      </div>

      {/* 🧭 الزاوية العلوية اليمنى أعلى شريط التمرير الرأسي (20x20px) — ltr-island */}
      <div
        className="w-[20px] h-[20px] shrink-0 bg-ruler-corner border-l border-ruler-border select-none"
        aria-hidden="true"
      />
    </div>
  );
});

export const ViewportFixedRulersSidebar = React.memo(function ViewportFixedRulersSidebar({
  showRuler,
  printMode,
  viewportHeight,
  originY,
  displayH,
  heightMM,
  canvasPxH,
  rulerUnit,
  marginPxY = 0,
  vSelectionBounds,
  onStartDragVGuide,
  lockUserGuides,
}: Omit<
  ViewportFixedRulersProps,
  | 'viewportWidth'
  | 'originX'
  | 'displayW'
  | 'widthMM'
  | 'canvasPxW'
  | 'onChangeRulerUnit'
  | 'onClearGuides'
  | 'hasGuides'
  | 'showUserGuides'
  | 'onToggleShowGuides'
  | 'onToggleLockGuides'
  | 'marginPxX'
  | 'hSelectionBounds'
>) {
  if (!showRuler || printMode) return null;

  // ltr-island: قياسات وتدريجات المسطرة الرأسية تُعرض من اليسار لليمين لمطابقة إحداثيات كانفس Konva
  return (
    <div
      className="w-[20px] h-full bg-ruler-surface border-r border-ruler-border z-(--z-ruler) shrink-0 select-none"
      dir="ltr"
    >
      <VerticalRuler
        viewportHeight={viewportHeight}
        originY={originY}
        displayH={displayH}
        mmHeight={heightMM}
        pxHeight={canvasPxH}
        unit={rulerUnit}
        marginPx={marginPxY}
        selectionBounds={vSelectionBounds}
        onPointerDown={lockUserGuides ? undefined : onStartDragVGuide}
        guidesLocked={lockUserGuides}
      />
    </div>
  );
});
