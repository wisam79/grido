import React from 'react';

import { FluentSettingRow } from '@/components/ui/blocks';
import { Switch } from '@/components/ui/switch';
import { previewWhite } from '@/lib/canvas/canvas-colors';
import { useEditorStore } from '@/lib/editor-store';
import { cn } from '@/lib/utils';

import { ColorField, ColorPanel } from './color-panel';
import { GradientPicker } from './gradient-picker';

/**
 * لوحة ألوان مساحة العمل المتقدمة للاستوديو
 * توفر عينات سريعة مباشرة + قطارة ألوان + منتقي مخصص
 */
/**
 * لوحة ألوان مساحة العمل المتقدمة للاستوديو
 * حقل هدف واحد + عجلة مضمّنة؛ العينات الجاهزة أُزيلت لصالح التخصيص الحر.
 */
export const StudioCanvasColorDeck = React.memo(function StudioCanvasColorDeck({
  color,
  onChange,
  className,
  compact = false,
  gradientColor2,
  onChangeGradientColor2,
  gradientAngle,
  onChangeGradientAngle,
}: {
  color: string;
  onChange: (hex: string) => void;
  className?: string;
  /** وضع مضغوط: ارتفاع أقل للحقل في الأدوات المدمجة */
  compact?: boolean;
  /** 🎨 تدرج الخلفية: لون النهاية — تفعيل التدرج يبدأ من اللون الأساسي الحالي */
  gradientColor2?: string | null;
  onChangeGradientColor2?: (c: string | null) => void;
  /** زاوية التدرج الخطي بالدرجات */
  gradientAngle?: number;
  onChangeGradientAngle?: (deg: number) => void;
}) {
  const hasGradientProps = typeof onChangeGradientColor2 === 'function';
  const isGradientActive = Boolean(gradientColor2);

  /** stops المكافئة للتدرج الحالي: بداية = اللون الأساسي، نهاية = اللون الثاني */
  const gradientStops: Array<number | string> = isGradientActive
    ? [0, color === 'transparent' ? previewWhite() : color, 1, gradientColor2 as string]
    : [0, color === 'transparent' ? previewWhite() : color, 1, '#2563EB'];

  /** استقبال stops من GradientPicker: اللون الأول = اللون الأساسي، الأخير = لون النهاية */
  const handleGradientStops = (stops: Array<number | string>) => {
    if (!hasGradientProps || stops.length < 4) return;
    const first = String(stops[1]);
    const last = String(stops[stops.length - 1]);
    onChange(first);
    onChangeGradientColor2(last);
  };

  /** تفعيل/إيقاف التدرج: التفعيل يبدأ التدرج من اللون الأساسي الحالي */
  const toggleGradient = () => {
    if (!hasGradientProps) return;
    onChangeGradientColor2(isGradientActive ? null : '#2563EB');
    useEditorStore.getState().pushHistory();
  };

  return (
    <ColorPanel wheelPosition="bottom">
      <div className={cn('w-full space-y-2.5 font-cairo', compact && 'space-y-1.5', className)}>
        <ColorField
          color={color}
          onChange={onChange}
          onCommit={() => useEditorStore.getState().pushHistory()}
          className={cn('w-full', compact && 'h-7')}
          ariaLabel="لون خلفية الورقة"
        />

        {/* تدرج خلفية الورقة — محرر اللونين والزاوية من GradientPicker الموحّد،
            بلا مبدّل نوع التعبئة (الورقة خطية دائماً) وبلا معرض التدرجات الجاهزة
            (المعرض الوحيد يعيش في تبويب الخلفيات) — فلا تتكرر أداة واحدة. */}
        {hasGradientProps && (
          <div className="space-y-2.5">
            <FluentSettingRow
              label="تعبئة متدرجة"
              control={
                <Switch
                  checked={isGradientActive}
                  onCheckedChange={toggleGradient}
                  aria-label="تعبئة متدرجة"
                />
              }
            />

            {isGradientActive && (
              <GradientPicker
                fillType="linear"
                color={color === 'transparent' ? previewWhite() : color}
                colorStops={gradientStops}
                onChangeType={() => {}}
                onChangeSolidColor={onChange}
                onChangeColorStops={handleGradientStops}
                onCommitColor={() => useEditorStore.getState().pushHistory()}
                angle={gradientAngle ?? 135}
                onChangeAngle={(deg) => onChangeGradientAngle?.(deg)}
                onCommitAngle={() => useEditorStore.getState().pushHistory()}
                showFillType={false}
                showPresets={false}
              />
            )}
          </div>
        )}
      </div>
    </ColorPanel>
  );
});
