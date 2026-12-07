import { FluentSliderField } from '@/components/ui/blocks';
import { Button } from '@/components/ui/button';
import { useRenderQuality } from '@/lib/canvas/render-quality';
import { useEditorStore } from '@/lib/editor-store';
import { FOCUS_RING } from '@/lib/ui/ui-compliance';
import { cn } from '@/lib/utils';

import { STUDIO_COLOR_PRESETS, type ImageAdjustValues } from './image-adjust-presets';

/** قوالب الألوان السريعة للاستوديوهات — مصدر مشترك بين التعديل الحر والكولاج. */
export function StudioColorPresets({
  values,
  onApply,
}: {
  values: ImageAdjustValues;
  onApply: (
    patch: Pick<Required<ImageAdjustValues>, 'brightness' | 'contrast' | 'saturation'>,
  ) => void;
}) {
  const brightness = values.brightness ?? 100;
  const contrast = values.contrast ?? 100;
  const saturation = values.saturation ?? 100;

  return (
    <div className="space-y-1.5 pb-2 border-b border-border/20">
      <span className="text-mini font-normal text-muted-foreground block">قوالب الاستوديو</span>
      <div className="grid grid-cols-2 gap-1.5">
        {STUDIO_COLOR_PRESETS.map((preset) => {
          const isActive =
            brightness === preset.brightness &&
            contrast === preset.contrast &&
            saturation === preset.saturation;
          return (
            <Button
              key={preset.id}
              type="button"
              variant="outline"
              size="sm"
              aria-pressed={isActive}
              className={cn(
                'h-7 text-mini rounded-md cursor-pointer',
                FOCUS_RING,
                isActive
                  ? 'border-primary/50 bg-primary/10 text-primary font-medium hover:bg-primary/15 hover:text-primary'
                  : 'font-normal border-border/80 hover:bg-primary/10 hover:text-primary hover:border-primary/40',
              )}
              onClick={() => {
                onApply({
                  brightness: preset.brightness,
                  contrast: preset.contrast,
                  saturation: preset.saturation,
                });
                useEditorStore.getState().pushHistory();
              }}
            >
              {preset.label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}

interface ImageFilterSlidersProps {
  targetId: string;
  values: ImageAdjustValues;
  includeBlur?: boolean;
  onPatch: (patch: Partial<ImageAdjustValues>) => void;
}

interface FilterSliderDef {
  key: keyof ImageAdjustValues;
  label: string;
  min: number;
  max: number;
  unit: string;
  defaultValue: number;
}

const BASE_SLIDERS: readonly FilterSliderDef[] = [
  { key: 'brightness', label: 'السطوع', min: 0, max: 200, unit: '%', defaultValue: 100 },
  { key: 'contrast', label: 'التباين', min: 0, max: 200, unit: '%', defaultValue: 100 },
  { key: 'saturation', label: 'التشبع', min: 0, max: 200, unit: '%', defaultValue: 100 },
];

const BLUR_SLIDER: FilterSliderDef = {
  key: 'blur',
  label: 'الضبابية',
  min: 0,
  max: 20,
  unit: 'px',
  defaultValue: 0,
};

/** منزلقات ضبط الصورة المشتركة (السطوع، التباين، التشبع، والضبابية الاختيارية) مع إدارة جودة السحب وسجل التراجع. */
export function ImageFilterSliders({
  targetId,
  values,
  includeBlur = false,
  onPatch,
}: ImageFilterSlidersProps) {
  const sliders = includeBlur ? [...BASE_SLIDERS, BLUR_SLIDER] : BASE_SLIDERS;
  const handleCommit = () => {
    useRenderQuality.getState().setIsDraggingFilter(false);
    useEditorStore.getState().pushHistory();
  };

  return (
    <div className="space-y-2.5 pt-1">
      {sliders.map((slider) => (
        <FluentSliderField
          key={slider.key}
          label={slider.label}
          value={values[slider.key] ?? slider.defaultValue}
          min={slider.min}
          max={slider.max}
          step={1}
          unit={slider.unit}
          defaultValue={slider.defaultValue}
          onChange={(v) => onPatch({ [slider.key]: v })}
          onCommit={handleCommit}
          onDragStart={() => useRenderQuality.getState().setIsDraggingFilter(true, targetId)}
          onDragEnd={() => useRenderQuality.getState().setIsDraggingFilter(false)}
        />
      ))}
    </div>
  );
}

/** شريط التقدم السفلي المدمج داخل أزرار عمليات الذكاء الاصطناعي النشطة. */
export function ButtonProgressBar({
  progress,
  tone = 'destructive',
}: {
  progress: number;
  tone?: 'destructive' | 'primary';
}) {
  const trackClass = tone === 'primary' ? 'bg-primary/20' : 'bg-destructive-foreground/30';
  const fillClass = tone === 'primary' ? 'bg-primary' : 'bg-destructive-foreground';

  return (
    <span aria-hidden="true" className={cn('absolute inset-x-0 bottom-0 h-0.5', trackClass)}>
      <span
        className={cn('block h-full transition-[width] duration-300', fillClass)}
        style={{ width: `${Math.round(progress)}%` }}
      />
    </span>
  );
}
