import React from 'react';
import { useShallow } from 'zustand/react/shallow';

import { useEditorStore } from '@/lib/editor-store';

interface CanvasBleedGuidesProps {
  displayW: number;
  displayH: number;
}

export const CanvasBleedGuides = React.memo(function CanvasBleedGuides({
  displayW,
  displayH,
}: CanvasBleedGuidesProps) {
  const {
    showBleedGuides,
    bleedMarginMM,
    safeMarginMM,
    cutShapeType,
    canvasWidth,
    printSettings,
    mode,
    template,
  } = useEditorStore(
    useShallow((state) => ({
      showBleedGuides: state.showBleedGuides,
      bleedMarginMM: state.bleedMarginMM,
      safeMarginMM: state.safeMarginMM,
      cutShapeType: state.cutShapeType,
      canvasWidth: state.canvasWidth,
      printSettings: state.printSettings,
      mode: state.mode,
      template: state.template,
    })),
  );

  if (!showBleedGuides || displayW <= 0 || displayH <= 0 || canvasWidth <= 0) {
    return null;
  }

  const activeTemplate = mode === 'single' ? template : null;
  const dpi = activeTemplate?.dpi || printSettings?.dpi || 300;
  // النسبة الدقيقة بين بكسل العرض الفعلي displayW والمليمترات (بتعريف القالب إن وُجد)
  const mmToDisplayPx =
    activeTemplate?.widthMM && activeTemplate.widthMM > 0
      ? displayW / activeTemplate.widthMM
      : (dpi / 25.4) * (displayW / canvasWidth);

  const bleedPx = Math.max(0, bleedMarginMM * mmToDisplayPx);
  const safePx = Math.max(1, safeMarginMM * mmToDisplayPx);

  // نصف قطر الاستدارة المطبعي القياسي للبطاقات (3.18 مم للبطاقات القياسية وشارات CR80)
  const cornerRadiusPx = Math.max(2, 3.18 * mmToDisplayPx);

  const cx = displayW / 2;
  const cy = displayH / 2;
  const rxCut = displayW / 2;
  const ryCut = displayH / 2;

  // ltr-island: خطوط النزيف والأمان والقص تتبع نظام الإحداثيات الديكارتي للكانفس Konva (الأصل في الزاوية العلوية اليسرى)
  return (
    <div
      className="absolute inset-0 pointer-events-none z-(--z-canvas-guides) select-none"
      style={{ overflow: 'visible' }}
      dir="ltr"
    >
      <svg
        width={displayW}
        height={displayH}
        viewBox={`0 0 ${displayW} ${displayH}`}
        className="w-full h-full"
        style={{ overflow: 'visible' }}
        xmlns="http://www.w3.org/2000/svg"
      >
        {cutShapeType === 'circle' ? (
          <>
            {/* خط النزيف الخارجي الدائري/البيضاوي (أحمر متقطع) */}
            {bleedPx > 0 && (
              <ellipse
                cx={cx}
                cy={cy}
                rx={rxCut + bleedPx}
                ry={ryCut + bleedPx}
                fill="none"
                stroke="var(--destructive)"
                strokeWidth="1.5"
                strokeDasharray="4 3"
              />
            )}
            {/* خط القص الدائري/البيضاوي الفعلي (أزرق) */}
            <ellipse
              cx={cx}
              cy={cy}
              rx={rxCut}
              ry={ryCut}
              fill="none"
              stroke="var(--info)"
              strokeWidth="1.5"
              strokeDasharray="4 2"
            />
            {/* خط منطقة الأمان الداخلي (أخضر متقطع) */}
            <ellipse
              cx={cx}
              cy={cy}
              rx={Math.max(2, rxCut - safePx)}
              ry={Math.max(2, ryCut - safePx)}
              fill="none"
              stroke="var(--success)"
              strokeWidth="1.2"
              strokeDasharray="3 3"
            />
          </>
        ) : (
          <>
            {/* خط النزيف الخارجي (أحمر متقطع) */}
            {bleedPx > 0 && (
              <rect
                x={-bleedPx}
                y={-bleedPx}
                width={displayW + bleedPx * 2}
                height={displayH + bleedPx * 2}
                rx={cutShapeType === 'rounded-rect' ? cornerRadiusPx + bleedPx : 0}
                fill="none"
                stroke="var(--destructive)"
                strokeWidth="1.5"
                strokeDasharray="4 3"
              />
            )}
            {/* خط القص الفعلي (أزرق) */}
            <rect
              x="0"
              y="0"
              width={displayW}
              height={displayH}
              rx={cutShapeType === 'rounded-rect' ? cornerRadiusPx : 0}
              fill="none"
              stroke="var(--info)"
              strokeWidth="1.5"
              strokeDasharray="4 2"
            />
            {/* خط منطقة الأمان الداخلي (أخضر متقطع) */}
            <rect
              x={safePx}
              y={safePx}
              width={Math.max(4, displayW - safePx * 2)}
              height={Math.max(4, displayH - safePx * 2)}
              rx={cutShapeType === 'rounded-rect' ? Math.max(0, cornerRadiusPx - safePx) : 0}
              fill="none"
              stroke="var(--success)"
              strokeWidth="1.2"
              strokeDasharray="3 3"
            />
          </>
        )}
      </svg>

      {/* شارة إيضاحية دقيقة لخطوط المطابع — متموضعة بذكاء أسفل الكانفس لمنع حجب التصاميم وبأرضية صلبة لمنع إجهاد الـ Compositor */}
      <div
        dir="rtl"
        className="absolute -bottom-7 start-0 flex items-center gap-1.5 bg-card px-2 py-0.5 rounded-md border border-border/80 text-micro font-bold shadow-fluent-4 font-cairo whitespace-nowrap"
      >
        <span className="flex items-center gap-1 text-info">
          <span className="w-1.5 h-1.5 rounded-full bg-info" />
          <span>قص</span>
        </span>
        <span className="text-muted-foreground/60">•</span>
        <span className="flex items-center gap-1 text-success">
          <span className="w-1.5 h-1.5 rounded-full bg-success" />
          <span>أمان ({safeMarginMM}مم)</span>
        </span>
        <span className="text-muted-foreground/60">•</span>
        <span className="flex items-center gap-1 text-destructive">
          <span className="w-1.5 h-1.5 rounded-full bg-destructive" />
          <span>نزيف ({bleedMarginMM}مم)</span>
        </span>
      </div>
    </div>
  );
});

CanvasBleedGuides.displayName = 'CanvasBleedGuides';
