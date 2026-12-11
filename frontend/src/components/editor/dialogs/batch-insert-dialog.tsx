import { useState, useEffect, useMemo, useRef } from 'react';
import { toast } from 'sonner';

import { FluentSliderField } from '@/components/ui/blocks';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogCloseButton,
} from '@/components/ui/dialog';
import {
  SquaresFour,
  FolderOpen,
  Plus,
  Trash,
  X,
  Images,
  Minus,
  Stack,
} from '@/components/ui/icons';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { buildCollageInsertPlan } from '@/lib/canvas/collage-insert';
import {
  resolveImageAspectRatio,
  resolveBatchImageAspectRatios,
} from '@/lib/canvas/image-dimensions';
import { getThumbnailSrc } from '@/lib/canvas/thumbnail-src';
import { mmToPx } from '@/lib/canvas/units';
import { useEditorStore } from '@/lib/editor-store';
import { getDocumentSession } from '@/lib/io/document-session';
import { openImageFileDialog, openDirectoryImageDialog } from '@/lib/io/file-dialog-utils';
import { createLogger } from '@/lib/logger';
import { getEffectiveDpi } from '@/lib/templates';
import { cn } from '@/lib/utils';
import { wailsIsDesktop } from '@/lib/wails-env';

import { SaveImageFromBase64 } from '../../../../wailsjs/go/main/App';

const logger = createLogger('batch-insert-dialog');

export interface BatchInsertDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialImages?: string[];
}

interface QueuedImage {
  id: string;
  src: string;
  aspectRatio: number;
  copies: number;
}

export function BatchInsertDialog({
  open,
  onOpenChange,
  initialImages = [],
}: BatchInsertDialogProps) {
  const [images, setImages] = useState<QueuedImage[]>([]);
  const [loading, setLoading] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const sessionRef = useRef(0);
  const loadAttemptRef = useRef(0);
  const processingRef = useRef(false);
  const beginLoad = () => {
    if (!open || processingRef.current) return null;
    const attempt = ++loadAttemptRef.current;
    const session = sessionRef.current;
    const documentSession = getDocumentSession();
    setLoading(true);
    return () =>
      attempt === loadAttemptRef.current &&
      session === sessionRef.current &&
      documentSession === getDocumentSession();
  };
  const handleOpenChange = (next: boolean) => {
    if (!next) {
      sessionRef.current += 1;
      loadAttemptRef.current += 1;
      processingRef.current = false;
    }
    onOpenChange(next);
  };

  // Layout settings
  const [layoutMode, setLayoutMode] = useState<'grid' | 'cascade' | 'collage'>('grid');
  const [columns, setColumns] = useState<number>(0); // 0 = Auto
  const [gapMm, setGapMm] = useState<number>(2);
  const [marginMm, setMarginMm] = useState<number>(4);
  const [centerLastRow, setCenterLastRow] = useState<boolean>(true);

  const mode = useEditorStore((state) => state.mode);

  // Reset states when dialog opens / closes (Wait UX Invariant)
  useEffect(() => {
    sessionRef.current += 1;
    loadAttemptRef.current += 1;
    processingRef.current = false;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIsProcessing(false);
    setLoading(false);
    if (!open) {
      setImages([]);
    }
    return () => {
      sessionRef.current += 1;
      loadAttemptRef.current += 1;
      processingRef.current = false;
    };
  }, [open]);

  // Load initial images if provided
  useEffect(() => {
    if (!open) return;
    if (initialImages && initialImages.length > 0) {
      let isMounted = true;
      const session = sessionRef.current;
      const attempt = ++loadAttemptRef.current;
      const documentSession = getDocumentSession();
      const isCurrent = () =>
        isMounted &&
        session === sessionRef.current &&
        attempt === loadAttemptRef.current &&
        documentSession === getDocumentSession();
      (async () => {
        setLoading(true);
        try {
          const loaded: QueuedImage[] = [];
          for (let i = 0; i < initialImages.length; i++) {
            const src = initialImages[i];
            const aspect = await resolveImageAspectRatio(src);
            if (!isCurrent()) return;
            loaded.push({
              id: crypto.randomUUID(),
              src,
              aspectRatio: aspect,
              copies: 1,
            });
          }
          if (isCurrent()) {
            setImages(loaded);
          }
        } catch (err) {
          if (isCurrent()) {
            logger.error('Initial images error:', err);
            toast.error('فشل استيراد الصور');
          }
        } finally {
          if (isCurrent()) setLoading(false);
        }
      })();
      return () => {
        isMounted = false;
      };
    }
  }, [open, initialImages]);

  // Total expanded copies count
  const totalCopies = useMemo(() => {
    return images.reduce((sum, img) => sum + Math.max(1, img.copies), 0);
  }, [images]);

  // Add individual files
  const handleAddFiles = async () => {
    const isCurrent = beginLoad();
    if (!isCurrent) return;
    try {
      const fileSrcs = await openImageFileDialog(true);
      if (!isCurrent() || !fileSrcs || fileSrcs.length === 0) return;

      const isDesktop = wailsIsDesktop();
      const normalizedSrcs: string[] = [];

      for (let i = 0; i < fileSrcs.length; i++) {
        let src = fileSrcs[i];
        if (isDesktop && src.startsWith('data:image/')) {
          try {
            const localPath = await SaveImageFromBase64(src);
            if (localPath) src = localPath;
          } catch (e) {
            logger.error('SaveImageFromBase64 failed:', e);
          }
        }
        if (!isCurrent()) return;
        normalizedSrcs.push(src);
      }

      const aspectMap = await resolveBatchImageAspectRatios(normalizedSrcs);
      if (!isCurrent()) return;

      const newItems: QueuedImage[] = normalizedSrcs.map((src) => ({
        id: crypto.randomUUID(),
        src,
        aspectRatio: aspectMap.get(src) || 1,
        copies: 1,
      }));

      setImages((prev) => [...prev, ...newItems]);
      toast.success(`تمت إضافة ${newItems.length} صورة للقائمة`);
    } catch (err) {
      if (!isCurrent()) return;
      logger.error('Add files error:', err);
      toast.error('فشل استيراد الصور');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };

  // Add entire directory
  const handleAddDirectory = async () => {
    const isCurrent = beginLoad();
    if (!isCurrent) return;
    try {
      const fileSrcs = await openDirectoryImageDialog();
      if (!isCurrent() || !fileSrcs || fileSrcs.length === 0) return;

      const isDesktop = wailsIsDesktop();
      const normalizedSrcs: string[] = [];

      for (let i = 0; i < fileSrcs.length; i++) {
        let src = fileSrcs[i];
        if (isDesktop && src.startsWith('data:image/')) {
          try {
            const localPath = await SaveImageFromBase64(src);
            if (localPath) src = localPath;
          } catch (e) {
            logger.error('SaveImageFromBase64 directory failed:', e);
          }
        }
        if (!isCurrent()) return;
        normalizedSrcs.push(src);
      }

      const aspectMap = await resolveBatchImageAspectRatios(normalizedSrcs);
      if (!isCurrent()) return;

      const newItems: QueuedImage[] = normalizedSrcs.map((src) => ({
        id: crypto.randomUUID(),
        src,
        aspectRatio: aspectMap.get(src) || 1,
        copies: 1,
      }));

      setImages((prev) => [...prev, ...newItems]);
      toast.success(`تم استيراد ${newItems.length} صورة`);
    } catch (err) {
      if (!isCurrent()) return;
      logger.error('Add directory error:', err);
      toast.error('فشل استيراد صور المجلد');
    } finally {
      if (isCurrent()) setLoading(false);
    }
  };

  const handleUpdateCopies = (id: string, delta: number) => {
    setImages((prev) =>
      prev.map((img) => {
        if (img.id === id) {
          const nextCopies = Math.max(1, Math.min(64, img.copies + delta));
          return { ...img, copies: nextCopies };
        }
        return img;
      }),
    );
  };

  const handleRemoveImage = (id: string) => {
    setImages((prev) => prev.filter((img) => img.id !== id));
  };

  const handleClearAll = () => {
    setImages([]);
  };

  const handleSetAllCopies = (copies: number) => {
    setImages((prev) => prev.map((img) => ({ ...img, copies: Math.max(1, copies) })));
  };

  // Execute Batch Insertion
  const handleExecute = async () => {
    if (!open || processingRef.current) return;
    if (images.length === 0) {
      toast.error('اختر صورة واحدة على الأقل');
      return;
    }

    const session = sessionRef.current;
    const documentSession = getDocumentSession();
    const isCurrent = () =>
      session === sessionRef.current && documentSession === getDocumentSession();
    processingRef.current = true;
    loadAttemptRef.current += 1;
    setLoading(false);
    try {
      setIsProcessing(true);

      // Expand images by their copies count
      const expandedItems: { src: string; aspectRatio: number }[] = [];
      for (const img of images) {
        const count = Math.max(1, img.copies);
        for (let c = 0; c < count; c++) {
          expandedItems.push({
            src: img.src,
            aspectRatio: img.aspectRatio,
          });
        }
      }

      const live = useEditorStore.getState();
      if (layoutMode === 'collage' || live.mode === 'collage') {
        const expandedSources = expandedItems.map((item) => item.src);
        const plan = buildCollageInsertPlan(live.slots, expandedSources, { scope: 'empty' });
        await live.setSlotImagesBatch(
          plan.assignments,
          plan.assignments[0]?.src || null,
          plan.remaining,
        );
        if (!isCurrent()) return;
        if (plan.assignments.length === 0) {
          toast.info('لا توجد خانات فارغة — حُفظت الصور في قائمة التعبئة');
        } else {
          toast.success(
            plan.remaining.length > 0
              ? `مُلئت ${plan.assignments.length} خانة · بقيت ${plan.remaining.length} صورة`
              : `مُلئت ${plan.assignments.length} خانة في الكولاج`,
          );
        }
      } else {
        // Canvas freeform / grid insertion
        const effectiveDpi = getEffectiveDpi(
          live.canvasWidth,
          live.canvasHeight,
          live.printSettings?.dpi ?? 300,
        );
        live.addImageElementsBatch(expandedItems, {
          layoutMode: layoutMode === 'cascade' ? 'cascade' : 'grid',
          columns: columns > 0 ? columns : undefined,
          gapPx: Math.round(mmToPx(gapMm, effectiveDpi)),
          marginPx: Math.round(mmToPx(marginMm, effectiveDpi)),
          centerLastRow,
        });
        toast.success(`تم إدراج ${expandedItems.length} صورة`);
      }

      // تفريغ الطابور بعد ترحيل العناصر (سواء أُدرجت أو أُضيفت لقائمة التعبئة) منعاً لتكرار الإرسال
      setImages([]);
      handleOpenChange(false);
    } catch (err) {
      if (!isCurrent()) return;
      logger.error('Execute batch insert error:', err);
      toast.error('فشل تنفيذ الإدراج المتعدد');
    } finally {
      if (session === sessionRef.current) {
        processingRef.current = false;
        setIsProcessing(false);
      }
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="w-[96vw] sm:max-w-[860px] max-h-[90vh] flex flex-col p-0 overflow-hidden bg-card border border-border/80 dark:border-white/10 rounded-xl shadow-fluent-16 font-cairo fluent-specular fluent-acrylic transition-colors duration-150 gap-0"
        dir="rtl"
      >
        {/* Header */}
        <DialogHeader className="px-6 py-4 border-b border-border/40 bg-card/80 backdrop-blur-md shrink-0">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <div className="min-w-0">
                <DialogTitle className="text-base font-bold text-foreground truncate">
                  إدراج دفعة
                </DialogTitle>
              </div>
            </div>

            <div className="flex items-center gap-2.5 shrink-0">
              {/* Quick stats badge */}
              {images.length > 0 && (
                <div className="flex items-center gap-2 text-xs font-semibold px-3 py-1.5 rounded-md bg-muted/60 border border-border/50 text-foreground">
                  <span>{images.length} صور</span>
                  <span className="text-muted-foreground">•</span>
                  <span className="text-primary">{totalCopies} إجمالي النسخ</span>
                </div>
              )}

              {/* زر الإغلاق المدمج في شريط العنوان */}
              <DialogCloseButton />
            </div>
          </div>
        </DialogHeader>

        {/* Action Toolbar */}
        <div className="px-6 py-2.5 bg-muted/30 border-b border-border/30 flex items-center justify-between gap-3 shrink-0 flex-wrap">
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={handleAddFiles}
              disabled={loading || isProcessing}
              className="h-8 rounded-md gap-1.5 text-xs font-medium border-border/60 hover:bg-primary/10 hover:text-primary hover:border-primary/40 transition-colors"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" weight="bold" />
              إدراج صور
            </Button>

            <Button
              variant="outline"
              size="sm"
              onClick={handleAddDirectory}
              disabled={loading || isProcessing}
              className="h-8 rounded-md gap-1.5 text-xs font-medium border-border/60 hover:bg-primary/10 hover:text-primary hover:border-primary/40 transition-colors"
            >
              <FolderOpen className="w-3.5 h-3.5 shrink-0" weight="bold" />
              إدراج مجلد
            </Button>
          </div>

          {images.length > 0 && (
            <div className="flex items-center gap-2">
              <div className="flex items-center gap-1 text-xs text-muted-foreground ms-2">
                <span>نسخ موحدة:</span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleSetAllCopies(2)}
                  className="h-7 px-2 text-xs rounded-md"
                >
                  ×2
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleSetAllCopies(4)}
                  className="h-7 px-2 text-xs rounded-md"
                >
                  ×4
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => handleSetAllCopies(8)}
                  className="h-7 px-2 text-xs rounded-md"
                >
                  ×8
                </Button>
              </div>

              <Button
                variant="ghost"
                size="sm"
                onClick={handleClearAll}
                disabled={isProcessing}
                className="h-8 rounded-md gap-1.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive transition-colors"
              >
                <Trash className="w-3.5 h-3.5 shrink-0" />
                مسح القائمة
              </Button>
            </div>
          )}
        </div>

        {/* Content Body */}
        {/* 🛡️ بلا min-h ثابت: تحت ~643px كان min-h-[360px] يغلب max-h-[56vh]
            فيدفع الفوتر خارج overflow-hidden — الجسم يتقلص بدلاً من ذلك */}
        <div className="grid grid-cols-1 md:grid-cols-12 gap-0 overflow-hidden flex-1 min-h-0 max-h-[56vh]">
          {/* Images Queue List (7 Cols) */}
          <div className="md:col-span-7 border-b md:border-b-0 md:border-e border-border/40 p-4 overflow-y-auto custom-scrollbar flex flex-col gap-2.5 bg-background/50">
            {images.length === 0 ? (
              <div className="flex flex-col items-center justify-center flex-1 py-12 px-4 text-center border-2 border-dashed border-border/50 rounded-md bg-muted/10">
                <div className="p-4 rounded-md bg-muted/40 text-muted-foreground mb-3">
                  <Images aria-hidden="true" className="w-8 h-8 shrink-0" weight="duotone" />
                </div>
                <h4 className="text-sm font-bold text-foreground">قائمة الصور فارغة</h4>
                <p className="text-xs text-muted-foreground mt-1 max-w-xs leading-relaxed">
                  اضغط "إدراج صور" أو "إدراج مجلد"
                </p>
                <div className="flex items-center gap-2 mt-4">
                  <Button
                    size="sm"
                    onClick={handleAddFiles}
                    className="h-8 gap-1.5 text-xs rounded-md"
                  >
                    <Plus className="w-3.5 h-3.5 shrink-0" weight="bold" /> اختيار صور
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={handleAddDirectory}
                    className="h-8 gap-1.5 text-xs rounded-md"
                  >
                    <FolderOpen className="w-3.5 h-3.5 shrink-0" weight="bold" /> اختيار مجلد
                  </Button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                {images.map((img, idx) => (
                  <div
                    key={img.id}
                    className="flex items-center gap-2.5 p-2 rounded-md bg-card border border-border/60 shadow-xs hover:border-border transition-colors"
                  >
                    {/* Thumbnail */}
                    <div className="w-14 h-14 rounded-md overflow-hidden bg-muted shrink-0 border border-border/40 relative flex items-center justify-center">
                      <img
                        src={getThumbnailSrc(img.src, 128)}
                        alt={`صورة ${idx + 1}`}
                        className="w-full h-full object-cover"
                        loading="lazy"
                        decoding="async"
                        draggable={false}
                        onError={(event) => {
                          const image = event.currentTarget;
                          image.onerror = null;
                          image.src = img.src;
                        }}
                      />
                      <span className="absolute bottom-0.5 end-0.5 text-micro font-bold px-1 rounded-md bg-black/60 text-white">
                        #{idx + 1}
                      </span>
                    </div>

                    {/* Meta & Copies Stepper */}
                    <div className="flex-1 min-w-0 flex flex-col justify-between h-14 py-0.5">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-semibold text-foreground truncate">
                          صورة {idx + 1}
                        </span>
                        <Button
                          variant="ghost"
                          size="icon"
                          aria-label={`إزالة صورة ${idx + 1}`}
                          title="إزالة"
                          onClick={() => handleRemoveImage(img.id)}
                          className="h-7 w-7 text-muted-foreground hover:text-destructive hover:bg-destructive/10 rounded-md"
                        >
                          <X className="w-3.5 h-3.5 shrink-0" weight="bold" />
                        </Button>
                      </div>

                      <div className="flex items-center justify-between mt-auto">
                        <span className="text-xs text-muted-foreground">النسخ:</span>
                        <div className="flex items-center gap-1 bg-muted/60 rounded-md p-0.5 border border-border/40">
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`تقليل نسخ صورة ${idx + 1}`}
                            disabled={img.copies <= 1}
                            onClick={() => handleUpdateCopies(img.id, -1)}
                            className="h-7 w-7 rounded text-muted-foreground hover:text-foreground"
                          >
                            <Minus className="w-3 h-3 shrink-0" weight="bold" />
                          </Button>
                          <span className="text-xs font-bold text-foreground w-5 text-center">
                            {img.copies}
                          </span>
                          <Button
                            variant="ghost"
                            size="icon"
                            aria-label={`زيادة نسخ صورة ${idx + 1}`}
                            onClick={() => handleUpdateCopies(img.id, 1)}
                            className="h-7 w-7 rounded text-muted-foreground hover:text-foreground"
                          >
                            <Plus className="w-3 h-3 shrink-0" weight="bold" />
                          </Button>
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Layout Settings Panel (5 Cols) */}
          <div className="md:col-span-5 p-5 overflow-y-auto custom-scrollbar flex flex-col gap-4 bg-muted/10">
            <h4 className="text-xs font-bold text-muted-foreground">خيارات التوزيع والمحاذاة</h4>

            {mode !== 'collage' && (
              <>
                {/* Layout Mode Selector */}
                <div className="space-y-1.5">
                  <Label id="batch-layout-mode" className="text-xs font-semibold text-foreground">
                    نمط التوزيع
                  </Label>
                  <div
                    role="group"
                    aria-labelledby="batch-layout-mode"
                    className="grid grid-cols-2 gap-1.5"
                  >
                    <Button
                      type="button"
                      variant={layoutMode === 'grid' ? 'default' : 'outline'}
                      size="sm"
                      aria-pressed={layoutMode === 'grid'}
                      onClick={() => setLayoutMode('grid')}
                      className={cn(
                        'h-8 rounded-md text-xs font-semibold gap-1.5 cursor-pointer transition-colors border-border/60',
                        layoutMode === 'grid'
                          ? 'bg-primary-action text-primary-foreground shadow-2xs font-bold'
                          : 'hover:bg-muted/60 text-foreground',
                      )}
                    >
                      <SquaresFour className="w-3.5 h-3.5 shrink-0" weight="bold" />
                      <span>شبكة منتظمة</span>
                    </Button>

                    <Button
                      type="button"
                      variant={layoutMode === 'cascade' ? 'default' : 'outline'}
                      size="sm"
                      aria-pressed={layoutMode === 'cascade'}
                      onClick={() => setLayoutMode('cascade')}
                      className={cn(
                        'h-8 rounded-md text-xs font-semibold gap-1.5 cursor-pointer transition-colors border-border/60',
                        layoutMode === 'cascade'
                          ? 'bg-primary-action text-primary-foreground shadow-2xs font-bold'
                          : 'hover:bg-muted/60 text-foreground',
                      )}
                    >
                      <Stack className="w-3.5 h-3.5 shrink-0" weight="bold" />
                      <span>تتالي درجي</span>
                    </Button>
                  </div>
                </div>

                {layoutMode === 'grid' && (
                  <>
                    {/* Columns */}
                    <div className="space-y-2 pt-1 border-t border-border/30">
                      <FluentSliderField
                        label="عدد الأعمدة"
                        value={columns}
                        min={0}
                        max={8}
                        step={1}
                        defaultValue={0}
                        valueFormatter={(val) => (val === 0 ? 'تلقائي ذكي' : `${val} أعمدة`)}
                        onChange={(val) => setColumns(val)}
                      />
                      <div className="flex justify-between text-micro text-muted-foreground">
                        <span>تلقائي</span>
                        <span>2</span>
                        <span>4</span>
                        <span>6</span>
                        <span>8</span>
                      </div>
                    </div>

                    {/* Spacing / Gap */}
                    <div className="space-y-2 pt-1 border-t border-border/30">
                      <FluentSliderField
                        label="المسافة البينية"
                        value={gapMm}
                        min={0}
                        max={20}
                        step={0.5}
                        unit="mm"
                        defaultValue={2}
                        onChange={(val) => setGapMm(val)}
                      />
                    </div>

                    {/* Margin */}
                    <div className="space-y-2 pt-1 border-t border-border/30">
                      <FluentSliderField
                        label="الهوامش"
                        value={marginMm}
                        min={0}
                        max={30}
                        step={1}
                        unit="mm"
                        defaultValue={4}
                        onChange={(val) => setMarginMm(val)}
                      />
                    </div>

                    {/* Center Last Row */}
                    <div className="flex items-center justify-between pt-2 border-t border-border/30">
                      <div className="space-y-0.5">
                        <Label
                          id="batch-center-last-row"
                          className="text-xs font-medium text-foreground"
                        >
                          توسيط الصف الأخير
                        </Label>
                        <p className="text-xs text-muted-foreground">توسيط عناصر الصف الناقص</p>
                      </div>
                      <Switch
                        aria-labelledby="batch-center-last-row"
                        checked={centerLastRow}
                        onCheckedChange={setCenterLastRow}
                      />
                    </div>
                  </>
                )}
              </>
            )}

            {mode === 'collage' && (
              <div className="p-2.5 rounded-md bg-primary/5 border border-primary/20 text-xs text-primary/90 mt-2">
                وضع الكولاج: تُملأ الخانات بترتيب الصور.
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <DialogFooter className="px-6 py-3.5 border-t border-border/40 bg-card/80 backdrop-blur-md flex flex-wrap items-center justify-between sm:justify-between gap-3 shrink-0">
          <div className="text-xs text-muted-foreground">
            {images.length > 0 ? (
              <span>
                جاهز لإنشاء <strong className="text-foreground">{totalCopies}</strong> عنصر
              </span>
            ) : (
              <span>اختر صوراً لتفعيل الإدراج</span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => onOpenChange(false)}
              disabled={isProcessing}
              className="h-8 rounded-md text-xs"
            >
              إلغاء
            </Button>

            <Button
              size="sm"
              onClick={handleExecute}
              disabled={images.length === 0 || isProcessing}
              className="h-8 rounded-md bg-primary-action hover:bg-primary-action-hover text-primary-foreground gap-1.5 text-xs font-semibold px-4 shadow-sm"
            >
              {isProcessing ? 'جاري الإدراج ...' : 'إدراج'}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
