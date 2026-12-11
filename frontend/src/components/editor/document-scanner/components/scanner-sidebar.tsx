import React from 'react';

import { FluentSegmentedControl } from '@/components/ui/blocks';
import { Button } from '@/components/ui/button';
import {
  FileText,
  Sparkle,
  ArrowsCounterClockwise,
  ArrowClockwise,
  ArrowCounterClockwise,
  IdentificationCard,
  Crop,
  Plus,
  Copy,
  Scan,
  Lightning,
  MagicWand,
  Drop,
  CheckSquareOffset,
  Circle,
  SquaresFour,
} from '@/components/ui/icons';
import { Label } from '@/components/ui/label';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

import { DocumentListItem } from './document-list-item';

import type {
  DetectedDocument,
  DocumentAspectType,
  ScannerFilterMode,
  DetectionMode,
} from '../core';

export interface ScannerSidebarProps {
  detectionMode?: DetectionMode;
  onModeChange?: (mode: DetectionMode) => void;
  detectedDocs: DetectedDocument[];
  activeDocIndex: number;
  selectedDocIds: string[];
  onSelectDoc: (index: number) => void;
  onToggleCheckDoc: (id: string) => void;
  onSelectAllDocs: () => void;
  onAddDocument?: () => void;
  onDeleteDoc?: (id: string) => void;
  onSplitIdCards?: () => void;
  isDetecting: boolean;
  onAutoDetect: (mode?: DetectionMode) => void;
  onReset: () => void;
  filterMode: ScannerFilterMode;
  onFilterChange: (mode: ScannerFilterMode) => void;
  aspectType: DocumentAspectType;
  onAspectChange: (aspect: DocumentAspectType) => void;
  rotation?: number;
  onRotateClockwise?: () => void;
  onRotateCounterClockwise?: () => void;
}

export const ScannerSidebar = React.memo(function ScannerSidebar({
  detectionMode = 'single',
  onModeChange,
  detectedDocs,
  activeDocIndex,
  selectedDocIds,
  onSelectDoc,
  onToggleCheckDoc,
  onSelectAllDocs,
  onAddDocument,
  onDeleteDoc,
  onSplitIdCards,
  isDetecting,
  onAutoDetect,
  onReset,
  filterMode,
  onFilterChange,
  aspectType,
  onAspectChange,
  rotation = 0,
  onRotateClockwise,
  onRotateCounterClockwise,
}: ScannerSidebarProps) {
  const isAllSelected = detectedDocs.length > 0 && selectedDocIds.length === detectedDocs.length;
  const isMultiActive = detectionMode === 'multi' || detectedDocs.length > 1;

  return (
    <div className="w-full md:w-72 flex flex-col gap-3 shrink-0 bg-card/60 dark:bg-card/40 p-3 rounded-md border border-border/60 overflow-y-auto h-auto md:h-full max-h-[40vh] md:max-h-none min-h-0 fluent-specular select-none custom-scrollbar">
      {/* 🔹 1. محدد نمط المسح (المسح المفرد الافتراضي vs المسح المتعدد الثانوي) */}
      <div className="space-y-2 bg-muted/40 dark:bg-muted/20 p-2.5 rounded-md border border-border/50">
        <div className="flex items-center justify-between">
          <Label className="text-xs font-bold text-foreground/90 flex items-center gap-1.5">
            <Scan size={15} weight="duotone" className="text-muted-foreground shrink-0" />
            <span>نمط المسح</span>
          </Label>
          <span className="text-micro text-muted-foreground font-semibold">
            {detectionMode === 'single' ? 'مستند واحد' : 'متعدد البطاقات'}
          </span>
        </div>

        {/* التبديل بين المفرد (الافتراضي) والمتعدد (الثانوي) */}
        <FluentSegmentedControl<'single' | 'multi'>
          layoutId="scanner-detection-mode-pill"
          value={detectionMode === 'multi' ? 'multi' : 'single'}
          onChange={(newMode) => {
            if (newMode === (detectionMode === 'multi' ? 'multi' : 'single')) return;
            onModeChange?.(newMode);
            onAutoDetect(newMode);
          }}
          size="sm"
          options={[
            {
              id: 'single',
              label: 'مفرد',
              icon: (
                <Sparkle
                  size={13}
                  weight={detectionMode === 'single' ? 'fill' : 'bold'}
                  className="shrink-0"
                />
              ),
              tooltip: 'مسح مستند',
              disabled: isDetecting,
            },
            {
              id: 'multi',
              label: 'متعدد',
              icon: (
                <SquaresFour
                  size={13}
                  weight={detectionMode === 'multi' ? 'fill' : 'bold'}
                  className="shrink-0"
                />
              ),
              tooltip: 'مسح متعدد',
              disabled: isDetecting,
            },
          ]}
        />

        {/* أزرار الإجراء السريعة للكشف */}
        <div className="pt-1">
          {detectionMode === 'single' ? (
            <Button
              variant="secondary"
              size="sm"
              className="w-full h-8 rounded-md font-bold text-xs flex items-center justify-center gap-2 cursor-pointer shadow-xs bg-secondary/80 hover:bg-secondary text-secondary-foreground border border-border/70 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
              onClick={() => onAutoDetect('single')}
              disabled={isDetecting}
            >
              {isDetecting ? (
                <ArrowClockwise
                  size={14}
                  weight="bold"
                  className="shrink-0 animate-spin text-muted-foreground"
                />
              ) : (
                <Sparkle size={15} weight="fill" className="shrink-0 text-warning" />
              )}
              <span>{isDetecting ? 'جاري الكشف ...' : 'كشف تلقائي'}</span>
            </Button>
          ) : (
            <div className="grid grid-cols-2 gap-1.5">
              <Button
                variant="secondary"
                size="sm"
                className="h-8 rounded-md font-bold text-xs flex items-center justify-center gap-1.5 cursor-pointer shadow-xs bg-secondary/80 hover:bg-secondary text-secondary-foreground border border-border/70 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
                onClick={() => onAutoDetect('multi')}
                disabled={isDetecting}
              >
                {isDetecting ? (
                  <ArrowClockwise size={14} weight="bold" className="shrink-0 animate-spin" />
                ) : (
                  <Scan size={14} weight="bold" className="shrink-0" />
                )}
                <span>كشف متعدد</span>
              </Button>

              {onSplitIdCards && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 rounded-md border-success/40 bg-success/10 hover:bg-success/20 text-success text-xs font-bold flex items-center justify-center gap-1 cursor-pointer focus-visible:ring-2 focus-visible:ring-success focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
                  onClick={onSplitIdCards}
                  disabled={isDetecting}
                >
                  <Copy size={13} weight="bold" className="shrink-0" />
                  <span>تقسيم وجه/خلف</span>
                </Button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 🔹 2. قائمة المستندات المتعددة المكتشفة (تظهر عند المسح المتعدد أو عند وجود أكثر من مستند) */}
      {isMultiActive && (
        <div className="space-y-2 bg-success/10 p-2.5 rounded-md border border-success/30 animate-in fade-in-50 duration-200">
          <div className="flex items-center justify-between">
            <Label className="text-xs font-bold text-success flex items-center gap-1.5">
              <FileText size={15} weight="duotone" className="shrink-0" />
              <span>المستندات المكتشفة ({detectedDocs.length})</span>
            </Label>
            <div className="flex items-center gap-1">
              {detectedDocs.length > 1 && (
                <Button
                  variant="ghost"
                  size="sm"
                  className="coarse-touch-target h-7 px-2 text-micro font-bold text-success hover:bg-success/20 cursor-pointer"
                  onClick={onSelectAllDocs}
                  disabled={isDetecting}
                >
                  {isAllSelected ? 'إلغاء الكل' : 'تحديد الكل'}
                </Button>
              )}
              {onAddDocument && (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="coarse-touch-target h-7 px-2 text-micro font-bold text-success hover:bg-success/20 cursor-pointer flex items-center gap-0.5"
                      onClick={onAddDocument}
                      disabled={isDetecting}
                    >
                      <Plus size={12} weight="bold" />
                      <span>إضافة</span>
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="top">إضافة مستند أو بطاقة يدوياً</TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>

          {detectedDocs.length > 0 && (
            <div className="flex flex-col gap-1 max-h-36 overflow-y-auto pe-0.5 custom-scrollbar">
              {detectedDocs.map((doc, idx) => (
                <DocumentListItem
                  key={doc.id}
                  doc={doc}
                  index={idx}
                  isActive={activeDocIndex === idx}
                  isSelected={selectedDocIds.includes(doc.id)}
                  canDelete={detectedDocs.length > 1}
                  disabled={isDetecting}
                  onSelect={onSelectDoc}
                  onToggleCheck={onToggleCheckDoc}
                  onDelete={onDeleteDoc}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* 🔹 3. معالجة وتصفية الورقة (6 فلاتر نقية) */}
      <div className="space-y-2 bg-muted/40 dark:bg-muted/20 p-2.5 rounded-md border border-border/50">
        <Label
          id="scanner-filters-label"
          className="text-xs font-bold text-foreground/90 flex items-center gap-1.5"
        >
          <MagicWand size={15} weight="duotone" className="text-muted-foreground shrink-0" />
          <span>فلاتر الورقة</span>
        </Label>
        <div
          role="group"
          aria-labelledby="scanner-filters-label"
          className="grid grid-cols-2 gap-1.5"
        >
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={filterMode === 'original' ? 'default' : 'outline'}
                size="sm"
                aria-pressed={filterMode === 'original'}
                className={cn(
                  'h-8 rounded-md text-xs font-semibold justify-start px-2.5 gap-2 cursor-pointer transition-colors border-border/50 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
                  filterMode === 'original'
                    ? 'bg-card text-foreground border-border/90 dark:border-white/20 shadow-xs font-bold ring-1 ring-border/40'
                    : 'hover:bg-muted/60 text-muted-foreground hover:text-foreground bg-transparent border-transparent',
                )}
                disabled={isDetecting}
                onClick={() => onFilterChange('original')}
              >
                <FileText
                  size={14}
                  weight={filterMode === 'original' ? 'fill' : 'regular'}
                  className="shrink-0"
                />
                <span>أصلي</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">ألوان وإضاءة الصورة الأصلية</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={filterMode === 'magic' ? 'default' : 'outline'}
                size="sm"
                aria-pressed={filterMode === 'magic'}
                className={cn(
                  'h-8 rounded-md text-xs font-bold justify-start px-2.5 gap-2 cursor-pointer transition-colors border-border/50 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
                  filterMode === 'magic'
                    ? 'bg-card text-foreground border-border/90 dark:border-white/20 shadow-xs font-bold ring-1 ring-border/40'
                    : 'hover:bg-muted/60 text-muted-foreground hover:text-foreground bg-transparent border-transparent',
                )}
                disabled={isDetecting}
                onClick={() => onFilterChange('magic')}
              >
                <Sparkle
                  size={14}
                  weight={filterMode === 'magic' ? 'fill' : 'duotone'}
                  className="shrink-0 text-warning"
                />
                <span>ذكي</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">تبييض الورقة وإزالة الظلال</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={filterMode === 'grayscale' ? 'default' : 'outline'}
                size="sm"
                aria-pressed={filterMode === 'grayscale'}
                className={cn(
                  'h-8 rounded-md text-xs font-semibold justify-start px-2.5 gap-2 cursor-pointer transition-colors border-border/50 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
                  filterMode === 'grayscale'
                    ? 'bg-card text-foreground border-border/90 dark:border-white/20 shadow-xs font-bold ring-1 ring-border/40'
                    : 'hover:bg-muted/60 text-muted-foreground hover:text-foreground bg-transparent border-transparent',
                )}
                disabled={isDetecting}
                onClick={() => onFilterChange('grayscale')}
              >
                <Circle
                  size={14}
                  weight={filterMode === 'grayscale' ? 'fill' : 'regular'}
                  className="shrink-0 text-muted-foreground"
                />
                <span>رمادي</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">رمادي ناعم للطباعة</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={filterMode === 'bw' ? 'default' : 'outline'}
                size="sm"
                aria-pressed={filterMode === 'bw'}
                className={cn(
                  'h-8 rounded-md text-xs font-semibold justify-start px-2.5 gap-2 cursor-pointer transition-colors border-border/50 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
                  filterMode === 'bw'
                    ? 'bg-card text-foreground border-border/90 dark:border-white/20 shadow-xs font-bold ring-1 ring-border/40'
                    : 'hover:bg-muted/60 text-muted-foreground hover:text-foreground bg-transparent border-transparent',
                )}
                disabled={isDetecting}
                onClick={() => onFilterChange('bw')}
              >
                <CheckSquareOffset
                  size={14}
                  weight={filterMode === 'bw' ? 'fill' : 'regular'}
                  className="shrink-0"
                />
                <span>أبيض وأسود</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">أبيض/أسود عالي التباين</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={filterMode === 'sharpen' ? 'default' : 'outline'}
                size="sm"
                aria-pressed={filterMode === 'sharpen'}
                className={cn(
                  'h-8 rounded-md text-xs font-semibold justify-start px-2.5 gap-2 cursor-pointer transition-colors border-border/50 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
                  filterMode === 'sharpen'
                    ? 'bg-card text-foreground border-border/90 dark:border-white/20 shadow-xs font-bold ring-1 ring-border/40'
                    : 'hover:bg-muted/60 text-muted-foreground hover:text-foreground bg-transparent border-transparent',
                )}
                disabled={isDetecting}
                onClick={() => onFilterChange('sharpen')}
              >
                <Lightning
                  size={14}
                  weight={filterMode === 'sharpen' ? 'fill' : 'duotone'}
                  className="shrink-0 text-info"
                />
                <span>شحذ</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">شحذ الحروف والأختام</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant={filterMode === 'deyellow' ? 'default' : 'outline'}
                size="sm"
                aria-pressed={filterMode === 'deyellow'}
                className={cn(
                  'h-8 rounded-md text-xs font-semibold justify-start px-2.5 gap-2 cursor-pointer transition-colors border-border/50 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
                  filterMode === 'deyellow'
                    ? 'bg-card text-foreground border-border/90 dark:border-white/20 shadow-xs font-bold ring-1 ring-border/40'
                    : 'hover:bg-muted/60 text-muted-foreground hover:text-foreground bg-transparent border-transparent',
                )}
                disabled={isDetecting}
                onClick={() => onFilterChange('deyellow')}
              >
                <Drop
                  size={14}
                  weight={filterMode === 'deyellow' ? 'fill' : 'duotone'}
                  className="shrink-0 text-warning"
                />
                <span>إزالة الاصفرار</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="left">إزالة اصفرار الورق القديم</TooltipContent>
          </Tooltip>
        </div>
      </div>

      {/* 🔹 4. قياس ونسبة المستند */}
      <div className="space-y-2 bg-muted/40 dark:bg-muted/20 p-2.5 rounded-md border border-border/50">
        <Label
          id="scanner-aspect-label"
          className="text-xs font-bold text-foreground/90 flex items-center gap-1.5"
        >
          <Crop size={15} weight="duotone" className="text-muted-foreground shrink-0" />
          <span>نسبة المستند</span>
        </Label>
        <div
          role="group"
          aria-labelledby="scanner-aspect-label"
          className="grid grid-cols-2 gap-1.5"
        >
          <Button
            variant={aspectType === 'free' ? 'default' : 'outline'}
            size="sm"
            aria-pressed={aspectType === 'free'}
            className={cn(
              'h-8 rounded-md text-xs font-bold cursor-pointer transition-colors border-border/50 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
              aspectType === 'free'
                ? 'bg-card text-foreground border-border/90 dark:border-white/20 shadow-xs font-bold ring-1 ring-border/40'
                : 'hover:bg-muted/60 text-muted-foreground hover:text-foreground bg-transparent border-transparent',
            )}
            disabled={isDetecting}
            onClick={() => onAspectChange('free')}
          >
            حر
          </Button>

          <Button
            variant={aspectType === 'a4_p' ? 'default' : 'outline'}
            size="sm"
            aria-pressed={aspectType === 'a4_p'}
            className={cn(
              'h-8 rounded-md text-xs font-semibold cursor-pointer transition-colors border-border/50 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
              aspectType === 'a4_p'
                ? 'bg-card text-foreground border-border/90 dark:border-white/20 shadow-xs font-bold ring-1 ring-border/40'
                : 'hover:bg-muted/60 text-muted-foreground hover:text-foreground bg-transparent border-transparent',
            )}
            disabled={isDetecting}
            onClick={() => onAspectChange('a4_p')}
          >
            A4 طولي
          </Button>

          <Button
            variant={aspectType === 'a4_l' ? 'default' : 'outline'}
            size="sm"
            aria-pressed={aspectType === 'a4_l'}
            className={cn(
              'h-8 rounded-md text-xs font-semibold cursor-pointer transition-colors border-border/50 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
              aspectType === 'a4_l'
                ? 'bg-card text-foreground border-border/90 dark:border-white/20 shadow-xs font-bold ring-1 ring-border/40'
                : 'hover:bg-muted/60 text-muted-foreground hover:text-foreground bg-transparent border-transparent',
            )}
            disabled={isDetecting}
            onClick={() => onAspectChange('a4_l')}
          >
            A4 عرضي
          </Button>

          <Button
            variant={aspectType === 'id_card' ? 'default' : 'outline'}
            size="sm"
            aria-pressed={aspectType === 'id_card'}
            className={cn(
              'h-8 rounded-md text-xs font-semibold cursor-pointer flex items-center justify-center gap-1.5 transition-colors border-border/50 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none',
              aspectType === 'id_card'
                ? 'bg-card text-foreground border-border/90 dark:border-white/20 shadow-xs font-bold ring-1 ring-border/40'
                : 'hover:bg-muted/60 text-muted-foreground hover:text-foreground bg-transparent border-transparent',
            )}
            disabled={isDetecting}
            onClick={() => onAspectChange('id_card')}
          >
            <IdentificationCard
              size={14}
              weight={aspectType === 'id_card' ? 'fill' : 'regular'}
              className="shrink-0"
            />
            <span>هوية</span>
          </Button>
        </div>
      </div>

      {/* 🔹 5. تدوير المستند وإعادة الضبط */}
      <div className="space-y-2 bg-muted/40 dark:bg-muted/20 p-2.5 rounded-md border border-border/50">
        <div className="flex items-center justify-between">
          <Label
            id="scanner-rotate-label"
            className="text-xs font-bold text-foreground/90 flex items-center gap-1.5"
          >
            <ArrowClockwise size={15} weight="duotone" className="text-muted-foreground shrink-0" />
            <span>التدوير والضبط</span>
          </Label>
          {((rotation % 360) + 360) % 360 !== 0 && (
            <span
              dir="ltr"
              className="text-micro font-mono text-foreground font-semibold px-1.5 py-0.5 rounded bg-muted border border-border/60"
            >
              {((rotation % 360) + 360) % 360}°
            </span>
          )}
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                disabled={isDetecting}
                onClick={onRotateCounterClockwise}
                className="h-8 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer border-border/50 bg-background/60 hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
              >
                <ArrowCounterClockwise
                  size={13}
                  weight="bold"
                  className="shrink-0 text-muted-foreground"
                />
                <span>90° يساراً</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">تدوير عكس عقارب الساعة</TooltipContent>
          </Tooltip>

          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="outline"
                size="sm"
                disabled={isDetecting}
                onClick={onRotateClockwise}
                className="h-8 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer border-border/50 bg-background/60 hover:bg-accent focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
              >
                <ArrowClockwise
                  size={13}
                  weight="bold"
                  className="shrink-0 text-muted-foreground"
                />
                <span>90° يميناً</span>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top">تدوير مع عقارب الساعة</TooltipContent>
          </Tooltip>
        </div>

        <Button
          variant="outline"
          size="sm"
          className="w-full h-8 rounded-md border-border/50 hover:bg-accent text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer bg-background/60 mt-1 focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
          onClick={onReset}
          disabled={isDetecting}
        >
          <ArrowsCounterClockwise
            size={13}
            weight="bold"
            className="text-muted-foreground shrink-0"
          />
          <span>إعادة الضبط</span>
        </Button>
      </div>
    </div>
  );
});
