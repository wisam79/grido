import { useShallow } from 'zustand/react/shallow';

import {
  FluentSection,
  FluentSettingRow,
  FluentSliderField,
  FluentSegmentedControl,
} from '@/components/ui/blocks';
import { CaretLeft, Minus, Plus } from '@/components/ui/icons';
import { Switch } from '@/components/ui/switch';
import { useEditorStore } from '@/lib/editor-store';
import { cn } from '@/lib/utils';
import { WORKSPACE_EVENTS } from '@/lib/workspace-events';

/* ═══════════════════════════════════════════════════════════════
   أداة الورق والقص — وصول سريع من الشريط الجانبي لكل ما يخص
   جاهزية الورقة للطباعة ولا يوجد في العمود الأيمن: النزيف، شكل
   القص، والنسخ على الورقة.
   قاعدة عدم التكرار: خطوط القص مملوكة للوحة الخصائص (CollageSettings)
   وأدوات العرض الإرشادية (الشبكة/الالتقاط/الأعمدة/المساطر) مملوكة
   لشريط الحالة السفلي (CanvasViewportDeck) فلا تُكرر هنا.
   ═══════════════════════════════════════════════════════════════ */

const CUT_SHAPES = [
  { id: 'rectangle', label: 'مستطيل' },
  { id: 'rounded-rect', label: 'زوايا ناعمة' },
  { id: 'circle', label: 'دائري' },
] as const;

const REPEAT_MODES = [
  { id: 'all', label: 'الكل', ariaLabel: 'شبكة كاملة' },
  { id: 'row', label: 'صفوف' },
  { id: 'column', label: 'أعمدة' },
] as const;

export function CollagePaperToolsTab() {
  const {
    showBleedGuides,
    setShowBleedGuides,
    bleedMarginMM,
    setBleedMarginMM,
    cutShapeType,
    setCutShapeType,
    printSettings,
    setPrintSettings,
  } = useEditorStore(
    useShallow((state) => ({
      showBleedGuides: state.showBleedGuides,
      setShowBleedGuides: state.setShowBleedGuides,
      bleedMarginMM: state.bleedMarginMM,
      setBleedMarginMM: state.setBleedMarginMM,
      cutShapeType: state.cutShapeType,
      setCutShapeType: state.setCutShapeType,
      printSettings: state.printSettings,
      setPrintSettings: state.setPrintSettings,
    })),
  );

  const copiesPerSheet = printSettings?.copiesPerSheet ?? 1;
  const repeatMode = printSettings?.repeatMode ?? 'all';
  const gapMM = printSettings?.gapMM ?? 0;

  return (
    <div
      className="flex min-w-0 flex-col font-cairo motion-safe:animate-in motion-safe:fade-in duration-150"
      dir="rtl"
    >
      <FluentSection title="النزيف" collapsible>
        <FluentSettingRow
          label="خطوط النزيف"
          control={
            <Switch
              checked={showBleedGuides}
              onCheckedChange={setShowBleedGuides}
              aria-label="خطوط النزيف"
            />
          }
        />

        <FluentSliderField
          label="هامش النزيف"
          value={bleedMarginMM}
          defaultValue={0}
          min={0}
          max={10}
          step={0.5}
          unit="mm"
          disabled={!showBleedGuides}
          onChange={setBleedMarginMM}
        />
      </FluentSection>

      <FluentSection title="شكل القص" collapsible>
        <div className="grid grid-cols-3 gap-2" role="group" aria-label="شكل القص">
          {CUT_SHAPES.map((shape) => (
            <button
              key={shape.id}
              type="button"
              aria-pressed={cutShapeType === shape.id}
              onClick={() => setCutShapeType(shape.id)}
              className={cn(
                'flex min-w-0 flex-col items-center gap-1.5 rounded-md border px-1 py-2 text-mini cursor-pointer transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
                cutShapeType === shape.id
                  ? 'border-primary bg-primary/10 text-primary'
                  : 'border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground',
              )}
            >
              <svg
                width="32"
                height="24"
                viewBox="0 0 32 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
                aria-hidden="true"
                focusable="false"
              >
                {shape.id === 'circle' ? (
                  <circle cx="16" cy="12" r="9" />
                ) : (
                  <rect
                    x="3"
                    y="3"
                    width="26"
                    height="18"
                    rx={shape.id === 'rounded-rect' ? 5 : 0}
                  />
                )}
              </svg>
              <span>{shape.label}</span>
            </button>
          ))}
        </div>

        {/* تنقل للوحـة الخصائص — خطوط القص وسماكتها ولونها هناك بلا تكرار */}
        <button
          type="button"
          onClick={() =>
            window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.openPropertiesPanel))
          }
          title="فتح لوحة الخصائص"
          className="flex h-8 w-full items-center gap-2 rounded-md border border-border/60 bg-card/45 px-2.5 text-xs text-muted-foreground transition-colors duration-150 hover:bg-accent/60 hover:text-foreground cursor-pointer focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
        >
          <span className="flex-1 text-start">الإطار وخطوط القص</span>
          <CaretLeft className="size-3.5 shrink-0" />
        </button>
      </FluentSection>

      {/* النسخ والمسافات على الورقة */}
      <FluentSection title="النسخ على الورقة" collapsible>
        <FluentSettingRow
          layout="vertical"
          label="وضع التكرار"
          control={
            <FluentSegmentedControl<(typeof REPEAT_MODES)[number]['id']>
              layoutId="paper-repeat-mode"
              variant="field"
              value={repeatMode}
              onChange={(mode) => setPrintSettings({ repeatMode: mode })}
              size="sm"
              className="w-full h-8 border-control-border bg-input"
              options={REPEAT_MODES.map((mode) => ({
                id: mode.id,
                label: mode.label,
                ariaLabel: 'ariaLabel' in mode ? mode.ariaLabel : undefined,
              }))}
            />
          }
        />

        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-foreground/90">عدد النسخ</span>
          <div
            className="flex h-8 items-center rounded-md border border-control-border bg-input px-0.5"
            dir="ltr"
            role="group"
            aria-label="عدد النسخ"
          >
            <button
              type="button"
              onClick={() => setPrintSettings({ copiesPerSheet: Math.max(1, copiesPerSheet - 1) })}
              disabled={copiesPerSheet <= 1}
              title="تقليل النسخ"
              aria-label="تقليل عدد النسخ"
              className="coarse-touch-target size-7 rounded-sm text-muted-foreground flex items-center justify-center cursor-pointer transition-colors duration-150 hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
            >
              <Minus className="size-3.5" weight="bold" aria-hidden="true" />
            </button>
            <span
              className="min-w-8 text-center text-xs font-mono font-bold text-foreground tabular-nums"
              dir="ltr"
            >
              {copiesPerSheet}
            </span>
            <button
              type="button"
              onClick={() => setPrintSettings({ copiesPerSheet: Math.min(48, copiesPerSheet + 1) })}
              disabled={copiesPerSheet >= 48}
              title="إضافة نسخة"
              aria-label="زيادة عدد النسخ"
              className="coarse-touch-target size-7 rounded-sm text-muted-foreground flex items-center justify-center cursor-pointer transition-colors duration-150 hover:bg-accent hover:text-foreground disabled:opacity-40 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
            >
              <Plus className="size-3.5" weight="bold" aria-hidden="true" />
            </button>
          </div>
        </div>

        <FluentSliderField
          label="المسافة بين النسخ"
          value={gapMM}
          min={0}
          max={20}
          step={1}
          unit="mm"
          defaultValue={0}
          onChange={(value) => setPrintSettings({ gapMM: value })}
        />
      </FluentSection>
    </div>
  );
}
