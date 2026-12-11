import { useState, useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';

import { FluentSettingRow, FluentSliderField } from '@/components/ui/blocks';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogCloseButton,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/huge-icon';
import { Warning } from '@/components/ui/icons';
import { Label } from '@/components/ui/label';
import { Progress } from '@/components/ui/progress';
import { Switch } from '@/components/ui/switch';
import { previewWhite } from '@/lib/canvas/canvas-colors';
import { useStageRef } from '@/lib/canvas/stage-context';
import { pxToMm } from '@/lib/canvas/units';
import { useEditorStore } from '@/lib/editor-store';
import {
  exportCanvas,
  downloadBlob,
  exportSlotCanvas,
  applyBleedAndCropMarks,
  runCmykExport,
  runPdfExport,
  CanvasTooLargeError,
} from '@/lib/export';
import { classifySaveResult } from '@/lib/io/save-result';
import { createLogger } from '@/lib/logger';
import { triggerMemoryTrim } from '@/lib/memory-trim';
import { MAX_BLEED_MM } from '@/lib/schema';
import { cn } from '@/lib/utils';
import { toErrorMessage } from '@/lib/wails-error';

import {
  SelectExportDirectory,
  SetTaskbarProgress,
  SendNotification,
  OpenFolder,
} from '../../../../wailsjs/go/main/App';

const logger = createLogger('export-dialog');

interface ExportDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** خيار راديو بصري موحّد (فضاء الألوان/الصيغة) — نفس مظهر خيارات الصيغة الأصلي. */
function FormatOptionButton({
  selected,
  title,
  subtitle,
  onClick,
  disabled = false,
  hint,
}: {
  selected: boolean;
  title: string;
  subtitle: string;
  onClick: () => void;
  /** خيار معطّل: يُرمَّد مع تعطيل النقر ويحمل تلميحاً يشرح السبب (RV-Print-27). */
  disabled?: boolean;
  /** نص تلميح التوضيح (title) الذي يظهر عند التحويم على الخيار المعطّل. */
  hint?: string;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-disabled={disabled}
      disabled={disabled}
      title={hint}
      onClick={onClick}
      className={`flex items-center gap-2.5 px-3 py-2.5 rounded-md border transition-colors select-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none ${
        disabled
          ? 'opacity-50 cursor-not-allowed border-border bg-muted/20 text-muted-foreground'
          : `cursor-pointer ${
              selected
                ? 'border-primary bg-primary/10 font-bold text-primary ring-1 ring-primary/20'
                : 'border-border hover:border-primary/50 bg-input hover:bg-muted/30 text-foreground'
            }`
      }`}
    >
      <div
        className={`w-4 h-4 rounded-full border flex items-center justify-center shrink-0 ${selected ? 'border-primary' : 'border-control-border'}`}
      >
        {selected && <div className="w-2 h-2 rounded-full bg-primary" />}
      </div>
      <div className="text-start min-w-0">
        <div className="font-semibold text-control">{title}</div>
        <div className="text-mini text-muted-foreground">{subtitle}</div>
      </div>
    </button>
  );
}

export function ExportDialog({ open, onOpenChange }: ExportDialogProps) {
  const isCancelledRef = useRef(false);
  const abortControllerRef = useRef<AbortController | null>(null);
  // 🛡️ رمز الجولة: بدء تصدير جديد يُبطل الجولة القديمة (يمنع تصديرين
  // متزامنين بعد السماح بالإغلاق أثناء التحميل — Bug#9 سابقاً بالمنع الكلي).
  const runTokenRef = useRef(0);
  const [format, setFormat] = useState<'png' | 'jpg' | 'pdf'>('png');
  // 🎨 فضاء الألوان: RGB (افتراضي، تصدير عميل) أو CMYK/TIFF في الخلفية
  const [colorSpace, setColorSpace] = useState<'rgb' | 'cmyk'>('rgb');
  const [quality, setQuality] = useState(95);
  const [loading, setLoading] = useState(false);
  const [batchExport, setBatchExport] = useState(false);
  const [progress, setProgress] = useState(0);
  const [exportStep, setExportStep] = useState('');
  const [exportMessage, setExportMessage] = useState<string | null>(null);
  const [isExportError, setIsExportError] = useState(false);
  const [bleedMM, setBleedMM] = useState(0);
  const [showCropMarks, setShowCropMarks] = useState(false);
  const stageRef = useStageRef();
  const {
    template,
    canvasWidth,
    canvasHeight,
    mode,
    elements,
    printSettings,
    slots,
    collageTemplate,
    collageMargin,
    collageGap,
    showBleedGuides,
    bleedMarginMM,
    backgroundColor,
  } = useEditorStore(
    useShallow((state) => ({
      template: state.template,
      canvasWidth: state.canvasWidth,
      canvasHeight: state.canvasHeight,
      mode: state.mode,
      elements: state.elements,
      printSettings: state.printSettings,
      slots: state.slots,
      collageTemplate: state.collageTemplate,
      collageMargin: state.collageMargin,
      collageGap: state.collageGap,
      showBleedGuides: state.showBleedGuides,
      bleedMarginMM: state.bleedMarginMM,
      backgroundColor: state.backgroundColor,
    })),
  );

  // قالب الصورة يخص الوضع الحر فقط — في الكولاج لا يُقرأ قالب سابق من الوضع الحر.
  const activeTemplate = mode === 'single' ? template : null;

  // ✂️ علامات القص لا تُرسم إلا داخل منطقة النزيف (applyBleedAndCropMarks):
  // بلا نزيف لا شيء يُرسم، فالمفتاح يُعطَّل مع تلميح بدل لا-فعل صامت.
  const cropMarksEnabled = bleedMM > 0;

  // إغلاق الجولة يُبطل رمزها نهائياً؛ إعادة الفتح لا تُحيي العمل المعلّق.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setLoading(false);
    setProgress(0);
    setExportStep('');
    setExportMessage(null);
    setIsExportError(false);
    SetTaskbarProgress(0, 'none').catch(() => {});
    isCancelledRef.current = !open;
    return () => {
      isCancelledRef.current = true;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      runTokenRef.current += 1;
      SetTaskbarProgress(0, 'none').catch(() => {});
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    if (showBleedGuides && bleedMarginMM > 0) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setBleedMM(bleedMarginMM);
      setShowCropMarks(true);
    } else {
      setBleedMM(0);
      setShowCropMarks(false);
    }
  }, [open, showBleedGuides, bleedMarginMM]);

  const handleOpenChange = (next: boolean) => {
    if (!next) {
      // الإبطال متزامن لكل مسارات الإغلاق، قبل وصول أي وعد مؤجّل.
      isCancelledRef.current = true;
      abortControllerRef.current?.abort();
      abortControllerRef.current = null;
      runTokenRef.current += 1;
      if (typeof document !== 'undefined' && document.body) {
        document.body.style.pointerEvents = '';
      }
      triggerMemoryTrim();
    }
    onOpenChange(next);
  };

  const handleExport = async () => {
    abortControllerRef.current?.abort();
    const abortController = new AbortController();
    abortControllerRef.current = abortController;
    const signal = abortController.signal;
    setLoading(true);
    setProgress(0);
    setExportStep('جاري فحص الصور...');
    setExportMessage(null);
    setIsExportError(false);
    isCancelledRef.current = false;
    runTokenRef.current += 1;
    const myRun = runTokenRef.current;
    // توقف عند إغلاق المستخدم أو عند بدء جولة أحدث
    const shouldStop = () =>
      signal.aborted || isCancelledRef.current || runTokenRef.current !== myRun;
    const showError = (message: string) => {
      setIsExportError(true);
      setExportMessage(message);
      toast.error(message);
    };
    SetTaskbarProgress(0, 'indeterminate').catch(() => {});
    setTimeout(async () => {
      try {
        if (shouldStop()) return;
        // 🖨️ كثافة الحفظ: نفس القيمة المعروضة في «الدقة» أعلى الحوار (قالب →
        // إعدادات طباعة → 300). تُرسل لمسار الحفظ ليحقنها في بايتات PNG/JPEG
        // لكل ملف (المفرد والمُجلَّد) — TIFF/CMYK لا يحمل بيانات كثافة.
        const exportDpi = activeTemplate?.dpi || printSettings.dpi || 300;
        // All branches must validate sources before rendering or opening a save dialog.
        if (mode === 'collage') {
          const {
            loadCollageSlotImages,
            runCollagePreflight,
            getLoadedImageDimensions,
            getCollageExportSlotRectsMM,
          } = await import('@/lib/export/collage-preflight-helpers');
          const loadResult = await loadCollageSlotImages(slots);
          if (shouldStop()) return;
          const preflight = runCollagePreflight({
            slots,
            slotRectsMM: getCollageExportSlotRectsMM(
              { slots, canvasWidth, canvasHeight, collageTemplate, collageMargin, collageGap },
              exportDpi,
              colorSpace === 'rgb' && format !== 'pdf' && batchExport,
            ),
            imageDimensions: getLoadedImageDimensions(slots, loadResult.loaded),
            failedSlotIds: loadResult.failedSlotIds,
          });
          if (preflight.blocking.length > 0) {
            showError(`تعذر التصدير: ${preflight.blocking[0].message}`);
            return;
          }
          if (preflight.warnings.length > 0) {
            toast.warning(
              preflight.warnings.length === 1
                ? preflight.warnings[0].message
                : `${preflight.warnings.length} تنبيهات جودة — سيتم التصدير`,
            );
          }
        } else {
          // 🔍 فحص عناصر الصور الحرة (الملصقات/الأختام) — كانت تُصدَّر بلا أي
          // حراسة: التكبير فوق قدرة المصدر كان يخفض الدقة الفعالة بصمت.
          const { resolveFreeformImageDimensions, runFreeformPreflight } =
            await import('@/lib/export/freeform-preflight');
          const dims = await resolveFreeformImageDimensions(elements);
          if (shouldStop()) return;
          const preflight = runFreeformPreflight({
            elements,
            canvasWidthMM: pxToMm(canvasWidth, exportDpi),
            canvasHeightMM: pxToMm(canvasHeight, exportDpi),
            canvasWidthPx: canvasWidth,
            canvasHeightPx: canvasHeight,
            imageDimensions: dims,
          });
          if (preflight.blocking.length > 0) {
            showError(`تعذر التصدير: ${preflight.blocking[0].message}`);
            return;
          }
          if (preflight.warnings.length > 0) {
            toast.warning(
              preflight.warnings.length === 1
                ? preflight.warnings[0].message
                : `${preflight.warnings.length} تنبيهات جودة — سيتم التصدير`,
            );
          }
        }
        // 📄 مسار PDF (sRGB): يُنفَّذ في الخلفية (Go) بمقاس فيزيائي دقيق
        if (colorSpace === 'rgb' && format === 'pdf') {
          const dpi = exportDpi;
          const widthMM = pxToMm(canvasWidth, dpi);
          const heightMM = pxToMm(canvasHeight, dpi);

          setExportStep('جاري إنشاء ملف PDF...');
          const { blob: pdfBlob, sourceFilename } = await runPdfExport({
            stage: stageRef.current,
            dpi,
            paperWidthMM: widthMM,
            paperHeightMM: heightMM,
            backgroundColor: backgroundColor === 'transparent' ? previewWhite() : backgroundColor,
            signal,
          });

          if (shouldStop()) return;

          const dateStr = new Date().toISOString().slice(0, 10);
          const name = activeTemplate
            ? `Grido_${(activeTemplate.name || 'Template').replace(/\s+/g, '_')}_${activeTemplate.widthMM}x${activeTemplate.heightMM}mm_${dateStr}.pdf`
            : `Grido_${mode === 'collage' ? 'Collage' : 'Design'}_${dateStr}_${Date.now().toString().slice(-4)}.pdf`;

          setExportStep('جاري حفظ ملف PDF...');
          const res = await downloadBlob(
            pdfBlob,
            name,
            undefined,
            undefined,
            sourceFilename,
            signal,
          );
          if (shouldStop()) return;
          SetTaskbarProgress(0, 'none').catch(() => {});
          const outcome = classifySaveResult(res);
          if (outcome === 'success') {
            setProgress(100);
            toast.success('تم تصدير ملف PDF بنجاح');
            SendNotification('Grido Studio', 'تم تصدير ملف PDF وحفظه', '').catch(() => {});
            onOpenChange(false);
          } else if (outcome === 'cancel') {
            setExportMessage('تم إلغاء التصدير');
            toast.info('تم إلغاء التصدير');
          } else {
            showError(toErrorMessage(res, 'فشل حفظ ملف PDF'));
          }
          return;
        }

        // 🎨 مسار CMYK: يُنفَّذ في الخلفية (Go) عبر ExportPrintSheet — لا يدعم
        // تصدير الخلايا المنفصلة، لذا يسبق فرع الدفعات ويُخرج التصميم كملف واحد.
        if (colorSpace === 'cmyk') {
          const dpi = exportDpi;
          // Match the actual RGB capture and preflight, not nominal template millimeters.
          const widthMM = pxToMm(canvasWidth, dpi);
          const heightMM = pxToMm(canvasHeight, dpi);

          setExportStep('جاري إنشاء ملف CMYK...');
          const { blob: cmykBlob, sourceFilename } = await runCmykExport({
            stage: stageRef.current,
            format: 'tiff',
            dpi,
            paperWidthMM: widthMM,
            paperHeightMM: heightMM,
            // مسار الطباعة يرسم فوق خلفية صلبة — الشفافية تُسطَّح إلى بياض المعاينة
            backgroundColor: backgroundColor === 'transparent' ? previewWhite() : backgroundColor,
            signal,
          });

          if (shouldStop()) return;

          const ext = 'tif';
          const dateStr = new Date().toISOString().slice(0, 10);
          const name = activeTemplate
            ? `Grido_${(activeTemplate.name || 'Template').replace(/\s+/g, '_')}_${activeTemplate.widthMM}x${activeTemplate.heightMM}mm_${dateStr}_CMYK.${ext}`
            : `Grido_${mode === 'collage' ? 'Collage' : 'Design'}_${dateStr}_${Date.now().toString().slice(-4)}_CMYK.${ext}`;

          setExportStep('جاري حفظ ملف CMYK...');
          const res = await downloadBlob(
            cmykBlob,
            name,
            undefined,
            undefined,
            sourceFilename,
            signal,
          );
          // نتيجة الحفظ القديمة لا تملك تقدّم الجولة الجديدة ولا إشعاراتها.
          if (shouldStop()) return;
          SetTaskbarProgress(0, 'none').catch(() => {});
          const outcome = classifySaveResult(res);
          if (outcome === 'success') {
            setProgress(100);
            toast.success('تم تصدير TIFF بنظام CMYK');
            SendNotification('Grido Studio', 'تم تصدير ملف CMYK وحفظه', '').catch(() => {});
            onOpenChange(false);
          } else if (outcome === 'cancel') {
            setExportMessage('تم إلغاء التصدير');
            toast.info('تم إلغاء التصدير');
          } else {
            showError(toErrorMessage(res, 'فشل حفظ ملف CMYK'));
          }
          return;
        }

        if (batchExport && mode === 'collage') {
          const validSlots = slots.filter((s) => s.imageSrc);
          if (validSlots.length === 0) {
            toast.error('لا توجد صور في الكولاج لتصديرها');
            setLoading(false);
            SetTaskbarProgress(0, 'none').catch(() => {});
            return;
          }

          // اختيار مجلد التصدير مرة واحدة لكافة الصور بدلاً من فتح نافذة لكل صورة
          setExportStep('اختيار مجلد التصدير...');
          const targetDir = await SelectExportDirectory();
          if (shouldStop()) return;
          if (!targetDir) {
            const message = `تم إلغاء التصدير قبل اختيار المجلد — حُفظت 0 من ${validSlots.length} صورة؛ تعذر 0؛ أُلغي 0؛ لم تُعالج ${validSlots.length}.`;
            setExportMessage(message);
            toast.info(message);
            return;
          }

          let successCount = 0;
          let refusedCount = 0;
          let cancelledCount = 0;
          let failureMessage = '';
          for (let i = 0; i < validSlots.length; i++) {
            if (shouldStop()) return;
            const slot = validSlots[i];
            const itemLabel = `${i + 1} من ${validSlots.length}`;
            try {
              setExportStep(`جاري إنشاء الصورة ${itemLabel}...`);
              const rasterFormat: 'png' | 'jpg' = format === 'jpg' ? 'jpg' : 'png';
              const blob = await exportSlotCanvas(slot.id, rasterFormat, quality / 100);
              if (shouldStop()) return;
              if (!blob) throw new Error('تعذر إنشاء الصورة');
              if (bleedMM > 0) setExportStep(`جاري تجهيز النزيف للصورة ${itemLabel}...`);
              const finalBlob =
                bleedMM > 0
                  ? await applyBleedAndCropMarks(
                      blob,
                      bleedMM,
                      showCropMarks,
                      rasterFormat,
                      quality / 100,
                      exportDpi,
                      signal,
                    )
                  : blob;
              if (shouldStop()) return;
              const ext = format === 'png' ? 'png' : 'jpg';
              const name = `collage-photo-${i + 1}-${Date.now()}.${ext}`;
              setExportStep(`جاري حفظ الصورة ${itemLabel}...`);
              const res = await downloadBlob(
                finalBlob,
                name,
                targetDir,
                exportDpi,
                undefined,
                signal,
              );
              if (shouldStop()) return;
              const outcome = classifySaveResult(res);
              if (outcome === 'cancel') {
                cancelledCount++;
                break;
              }
              if (outcome === 'error') {
                refusedCount++;
                failureMessage = toErrorMessage(res, 'فشل حفظ الصورة');
                break;
              }
              successCount++;
              // التقدم يقيس الملفات المحفوظة، لا الالتقاط أو مرور الوقت.
              const pct = Math.floor((successCount / validSlots.length) * 100);
              setProgress(pct);
              SetTaskbarProgress(pct, 'normal').catch(() => {});
            } catch (err) {
              if (shouldStop()) return;
              refusedCount++;
              failureMessage = toErrorMessage(err, 'حدث خطأ أثناء تصدير الصورة');
              logger.error('Batch export item failed:', err);
              break;
            }

            if (i + 1 < validSlots.length) {
              await new Promise((r) => setTimeout(r, 60));
            }
          }

          if (shouldStop()) return;

          SetTaskbarProgress(0, 'none').catch(() => {});
          const remaining = validSlots.length - successCount - refusedCount - cancelledCount;
          const summary = `حُفظت ${successCount} من ${validSlots.length} صورة؛ تعذر ${refusedCount}؛ أُلغي ${cancelledCount}؛ لم تُعالج ${remaining}.`;
          const message = failureMessage ? `${summary} ${failureMessage}` : summary;
          setExportMessage(message);
          const folderAction = {
            action: {
              label: 'فتح المجلد',
              onClick: () =>
                OpenFolder(targetDir).catch((err) => logger.error('فتح مجلد التصدير فشل:', err)),
            },
          };
          if (successCount === validSlots.length) {
            toast.success(message, folderAction);
            SendNotification('Grido Studio', `تم تصدير ${successCount} صورة للمجلد`, '').catch(
              () => {},
            );
            onOpenChange(false);
          } else if (successCount > 0) {
            toast.warning(message, folderAction);
          } else if (cancelledCount > 0) {
            toast.info(message);
          } else {
            toast.error(message);
          }
        } else {
          setExportStep('جاري إنشاء الصورة...');
          const rasterFormat: 'png' | 'jpg' = format === 'jpg' ? 'jpg' : 'png';
          const blob = await exportCanvas(rasterFormat, quality / 100, stageRef.current);
          // المستخدم أغلق النافذة أثناء التصدير — لا نُظهر حوار الحفظ ولا رسائل (إصلاح Bug#9)
          if (blob && !shouldStop()) {
            setExportStep('جاري تجهيز النزيف وعلامات القص...');
            const finalBlob = await applyBleedAndCropMarks(
              blob,
              bleedMM,
              showCropMarks,
              rasterFormat,
              quality / 100,
              exportDpi,
              signal,
            );
            if (shouldStop()) return;
            const ext = format === 'png' ? 'png' : 'jpg';
            const dateStr = new Date().toISOString().slice(0, 10);
            const name = activeTemplate
              ? `Grido_${(activeTemplate.name || 'Template').replace(/\s+/g, '_')}_${activeTemplate.widthMM}x${activeTemplate.heightMM}mm_${dateStr}.${ext}`
              : mode === 'collage'
                ? `Grido_Collage_${dateStr}_${Date.now().toString().slice(-4)}.${ext}`
                : `Grido_Design_${dateStr}_${Date.now().toString().slice(-4)}.${ext}`;
            setExportStep('جاري حفظ الصورة...');
            const res = await downloadBlob(
              finalBlob,
              name,
              undefined,
              exportDpi,
              undefined,
              signal,
            );
            // المستخدم أغلق أثناء الحفظ — لا نغيّر حالة الجولة الجديدة.
            if (shouldStop()) return;
            SetTaskbarProgress(0, 'none').catch(() => {});
            const outcome = classifySaveResult(res);
            if (outcome === 'success') {
              setProgress(100);
              toast.success('تم تصدير الصورة بنجاح');
              SendNotification('Grido Studio', 'تم تصدير الصورة وحفظها', '').catch(() => {});
              onOpenChange(false);
            } else if (outcome === 'cancel') {
              setExportMessage('تم إلغاء التصدير');
              toast.info('تم إلغاء التصدير');
            } else {
              showError(toErrorMessage(res, 'فشل حفظ الصورة'));
            }
          } else if (shouldStop()) {
            // إلغاء المستخدم — الجولة القديمة لا تملك مؤشرات الجولة الحالية.
            return;
          } else {
            SetTaskbarProgress(0, 'none').catch(() => {});
            showError('تعذر إنشاء الصورة');
          }
        }
      } catch (e) {
        if (!shouldStop()) {
          SetTaskbarProgress(0, 'error').catch(() => {});
          setTimeout(() => {
            if (!shouldStop()) SetTaskbarProgress(0, 'none').catch(() => {});
          }, 2500);
          if (e instanceof CanvasTooLargeError) {
            showError(
              `الأبعاد كبيرة جداً (${e.width}×${e.height} بكسل ≈ ${(e.pixelCount / 1e6).toFixed(1)} ميجابكسل) — الحد الأقصى 50 ميجابكسل. اخفض المقاس أو DPI.`,
            );
          } else {
            logger.error('Export failed:', e);
            showError(toErrorMessage(e, 'حدث خطأ أثناء التصدير'));
          }
        }
      } finally {
        if (abortControllerRef.current === abortController) {
          abortControllerRef.current = null;
        }
        if (!shouldStop()) {
          setLoading(false);
          SetTaskbarProgress(0, 'none').catch(() => {});
          if (typeof document !== 'undefined' && document.body) {
            document.body.style.pointerEvents = '';
          }
          triggerMemoryTrim();
        }
      }
    }, 50);
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="w-[calc(100%-2rem)] sm:max-w-lg max-h-[90vh] flex flex-col overflow-hidden font-cairo rounded-xl border border-border bg-card p-4 sm:p-5"
        dir="rtl"
      >
        <DialogHeader className="border-b border-border/40 pb-3 shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="min-w-0">
                <DialogTitle className="text-base font-bold truncate">تصدير الصورة</DialogTitle>
                <DialogDescription className="sr-only">
                  ضبط صيغة ودقة الملف وخيارات النزيف وعلامات القص قبل التصدير
                </DialogDescription>
              </div>
            </div>
            <DialogCloseButton />
          </div>
        </DialogHeader>

        <div className="flex-1 min-h-0 overflow-y-auto custom-scrollbar pe-1 space-y-4 py-1">
          <div>
            <Label
              id="export-colorspace-label"
              className="text-control mb-2 block font-semibold text-foreground"
            >
              فضاء الألوان
            </Label>
            <div
              role="group"
              aria-labelledby="export-colorspace-label"
              className="grid grid-cols-2 gap-2"
            >
              <FormatOptionButton
                selected={colorSpace === 'rgb'}
                title="RGB"
                subtitle="شاشة وطباعة رقمية"
                onClick={() => setColorSpace('rgb')}
              />
              <FormatOptionButton
                selected={colorSpace === 'cmyk'}
                title="CMYK"
                subtitle="مطابع الأوفست"
                onClick={() => setColorSpace('cmyk')}
              />
            </div>
          </div>

          <div>
            <Label
              id="export-format-label"
              className="text-control mb-2 block font-semibold text-foreground"
            >
              صيغة الملف
            </Label>
            <div
              role="group"
              aria-labelledby="export-format-label"
              className={`grid gap-2 ${colorSpace === 'rgb' ? 'grid-cols-1 sm:grid-cols-3' : 'grid-cols-1'}`}
            >
              {colorSpace === 'rgb' ? (
                <>
                  <FormatOptionButton
                    selected={format === 'png'}
                    title="PNG"
                    subtitle="جودة فائقة وشفافية"
                    onClick={() => setFormat('png')}
                  />
                  <FormatOptionButton
                    selected={format === 'jpg'}
                    title="JPG"
                    subtitle="حجم أصغر"
                    onClick={() => setFormat('jpg')}
                  />
                  <FormatOptionButton
                    selected={format === 'pdf'}
                    title="PDF"
                    subtitle="مقاس فيزيائي"
                    onClick={() => setFormat('pdf')}
                  />
                </>
              ) : (
                <FormatOptionButton
                  selected
                  disabled
                  hint="مسار CMYK يُصدِّر TIFF فقط بدون ضغط فاقد"
                  title="TIFF"
                  subtitle="فصل أحبار حقيقي — بلا فقد"
                  onClick={() => {}}
                />
              )}
            </div>
          </div>

          {colorSpace === 'cmyk' && (
            <p className="text-control text-muted-foreground">
              ملف TIFF بفصل أحبار CMYK، بنفس دقة التصميم ودون نزيف أو علامات قص.
            </p>
          )}
          {colorSpace === 'rgb' && format === 'pdf' && (
            <p className="text-control text-muted-foreground">
              ملف PDF بمقاس فيزيائي دقيق (sRGB)، جاهز للطباعة دون نزيف أو تقسيم للخلايا.
            </p>
          )}

          {/* 🖨️ RV-Print-27: شريط الجودة لصيغ JPEG/RGB فقط — مسار CMYK أصبح TIFF
              حصراً (فصل أحبار بلا فقد) فلا معنى لضبط جودة الضغط عنده. */}
          {colorSpace === 'rgb' && format === 'jpg' && (
            <div className="py-1">
              <FluentSliderField
                label="جودة الصورة"
                value={quality}
                min={50}
                max={100}
                step={5}
                unit="%"
                defaultValue={95}
                onChange={setQuality}
              />
            </div>
          )}

          <div className="border-y border-border/60 py-3 text-control space-y-2">
            <div className="flex justify-between">
              <span className="text-muted-foreground font-semibold">الأبعاد:</span>
              <span dir="ltr" className="font-mono font-semibold tabular-nums">
                {canvasWidth}×{canvasHeight}px
              </span>
            </div>
            {activeTemplate ? (
              <>
                <div className="flex justify-between">
                  <span className="text-muted-foreground font-semibold">الحجم الفعلي:</span>
                  <span dir="ltr" className="font-semibold tabular-nums">
                    {activeTemplate.widthMM}×{activeTemplate.heightMM} مم
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground font-semibold">الدقة:</span>
                  <span dir="ltr" className="font-mono tabular-nums">
                    {activeTemplate.dpi} DPI
                  </span>
                </div>
              </>
            ) : (
              <>
                <div className="flex justify-between">
                  <span className="text-muted-foreground font-semibold">الحجم الفعلي:</span>
                  <span dir="ltr" className="font-semibold tabular-nums">
                    {Math.round(pxToMm(canvasWidth, printSettings.dpi))}×
                    {Math.round(pxToMm(canvasHeight, printSettings.dpi))} مم
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground font-semibold">الدقة:</span>
                  <span dir="ltr" className="font-mono tabular-nums">
                    {printSettings.dpi} DPI
                  </span>
                </div>
              </>
            )}
            <div className="flex justify-between pt-1.5 border-t border-border/50 mt-1">
              <span className="text-muted-foreground font-semibold">الحجم التقريبي:</span>
              <span dir="ltr" className="font-mono font-semibold tabular-nums">
                {colorSpace === 'cmyk'
                  ? (((canvasWidth * canvasHeight * 4) / 1024 / 1024) * 1.0).toFixed(1)
                  : format === 'png'
                    ? (((canvasWidth * canvasHeight * 4) / 1024 / 1024) * 0.6).toFixed(1)
                    : format === 'pdf'
                      ? (((canvasWidth * canvasHeight * 3) / 1024 / 1024) * 0.45).toFixed(1)
                      : (
                          ((canvasWidth * canvasHeight * 3) / 1024 / 1024) *
                          0.35 *
                          (quality / 100)
                        ).toFixed(1)}{' '}
                MB
              </span>
            </div>
          </div>

          <div className="space-y-3">
            {(activeTemplate?.dpi || printSettings.dpi || 300) < 150 && (
              <div className="p-3 bg-destructive/10 border border-destructive/30 rounded-md text-xs text-destructive flex items-start gap-2">
                <Warning aria-hidden="true" className="shrink-0 mt-0.5 w-4 h-4" weight="duotone" />
                <span className="font-medium">
                  الدقة الحالية ({activeTemplate?.dpi || printSettings.dpi} DPI) منخفضة. يُفضل 300
                  DPI للطباعة.
                </span>
              </div>
            )}

            {colorSpace === 'cmyk' && (
              <div className="p-2.5 bg-warning/10 border border-warning/20 rounded-md text-xs text-warning flex items-start gap-2">
                <Warning
                  aria-hidden="true"
                  className="text-warning shrink-0 mt-0.5 w-4 h-4"
                  weight="duotone"
                />
                <span className="font-medium">
                  CMYK لمطابع الأوفست — قد يختلف التباين عن المعاينة.
                </span>
              </div>
            )}

            {colorSpace === 'rgb' && format !== 'pdf' && (
              <>
                <div className="space-y-3">
                  <FluentSliderField
                    label="هامش النزيف والقص"
                    value={bleedMM}
                    min={0}
                    max={MAX_BLEED_MM}
                    step={1}
                    unit="mm"
                    defaultValue={0}
                    onChange={setBleedMM}
                  />
                  <FluentSettingRow
                    label="علامات القص الإرشادية"
                    description={
                      cropMarksEnabled ? 'خطوط حول منطقة النزيف' : 'تتطلب هامش نزيف أكبر من 0 مم'
                    }
                    tooltip="تُرسم العلامات داخل منطقة النزيف حول حدود التصميم؛ يمنع النزيف ظهور حواف بيضاء بعد القص."
                    control={
                      <Switch
                        checked={showCropMarks && cropMarksEnabled}
                        onCheckedChange={setShowCropMarks}
                        disabled={!cropMarksEnabled}
                        aria-label="علامات القص الإرشادية"
                      />
                    }
                  />
                </div>
              </>
            )}

            {mode === 'collage' && colorSpace === 'rgb' && format !== 'pdf' && (
              <div className="border-t border-border/50 pt-3">
                <FluentSettingRow
                  label="تصدير الصور كملفات منفصلة"
                  description="حفظ كل صورة كملف مستقل"
                  control={
                    <Switch
                      checked={batchExport}
                      onCheckedChange={setBatchExport}
                      aria-label="تصدير الصور كملفات منفصلة"
                    />
                  }
                />
              </div>
            )}
          </div>
        </div>

        {loading && (
          <div className="px-1 pb-2 space-y-1" role="status" aria-live="polite">
            <div className="flex justify-between text-xs text-muted-foreground font-medium">
              <span>{exportStep}</span>
              {batchExport && colorSpace === 'rgb' && format !== 'pdf' && mode === 'collage' && (
                <span className="font-mono font-bold text-primary">{progress}% محفوظ</span>
              )}
            </div>
            {batchExport && colorSpace === 'rgb' && format !== 'pdf' && mode === 'collage' && (
              <Progress
                value={progress}
                aria-label="الصور المحفوظة"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={progress}
                aria-valuetext={`${progress}% من الصور محفوظة`}
                className="h-1.5"
              />
            )}
          </div>
        )}
        {!loading && exportMessage && (
          <p
            role={isExportError ? 'alert' : 'status'}
            className={cn(
              'text-control rounded-md',
              isExportError
                ? 'bg-destructive/10 border border-destructive/20 px-2.5 py-1.5 text-destructive font-semibold'
                : 'text-foreground',
            )}
          >
            {exportMessage}
          </p>
        )}

        <DialogFooter className="gap-2 border-t border-border/60 pt-3 shrink-0">
          <Button
            variant="outline"
            onClick={() => handleOpenChange(false)}
            className="h-8 px-4 text-control font-semibold rounded-md cursor-pointer"
          >
            {loading ? 'إيقاف التصدير' : 'إلغاء'}
          </Button>
          <Button
            onClick={handleExport}
            disabled={loading}
            className="h-8 px-5 text-control font-semibold rounded-md gap-1.5 cursor-pointer"
          >
            {loading ? (
              <>
                <Spinner className="w-3.5 h-3.5" size={14} />
                <span>جاري التصدير ...</span>
              </>
            ) : (
              <span>تصدير</span>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
