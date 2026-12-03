import { useEffect, useState, useCallback } from 'react';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogCloseButton,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/huge-icon';
import {
  Sparkle,
  DownloadSimple,
  ArrowLeft,
  ArrowsClockwise,
  CheckCircle,
  ShieldCheck,
  WarningCircle,
  Globe,
  Tag,
} from '@/components/ui/icons';
import { flushAutoSave } from '@/hooks/use-autosave';
import { useEditorStore } from '@/lib/editor-store';
import { createLogger } from '@/lib/logger';
import { toErrorMessage } from '@/lib/wails-error';
import { WORKSPACE_EVENTS } from '@/lib/workspace-events';

import { CheckForUpdate, DownloadAndInstallUpdate } from '../../../../wailsjs/go/main/App';
import { EventsOn, BrowserOpenURL } from '../../../../wailsjs/runtime/runtime';

import type { service } from '../../../../wailsjs/go/models';

const logger = createLogger('update-notifier');

/**
 * معالجة وتنسيق ملاحظات التحديث لتحويل أسطر Markdown إلى عناصر واجهة نقية
 */
function FormattedReleaseNotes({ notes }: { notes: string }) {
  const lines = notes
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  return (
    <div className="space-y-1.5 text-xs text-muted-foreground leading-relaxed">
      {lines.map((line, idx) => {
        // العناوين
        if (line.startsWith('#')) {
          const cleanTitle = line.replace(/^#+\s*/, '').replace(/\*\*/g, '');
          return (
            <div
              key={idx}
              className="text-foreground font-bold text-xs pt-1 first:pt-0 flex items-center gap-1.5 border-b border-border/40 pb-1"
            >
              <Tag className="w-3.5 h-3.5 text-muted-foreground shrink-0" weight="duotone" />
              <span>{cleanTitle}</span>
            </div>
          );
        }

        // عناصر القوائم
        if (line.startsWith('-') || line.startsWith('*')) {
          const cleanItem = line.replace(/^[-*]\s*/, '').replace(/\*\*/g, '');
          return (
            <div key={idx} className="flex items-start gap-2 ps-1 text-xs text-foreground/90">
              <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/80 mt-1.5 shrink-0" />
              <span>{cleanItem}</span>
            </div>
          );
        }

        // نص عادي
        return (
          <p key={idx} className="text-xs text-muted-foreground">
            {line.replace(/\*\*/g, '')}
          </p>
        );
      })}
    </div>
  );
}

export function UpdateNotifier() {
  const accountModalOpen = useEditorStore((state) => state.accountModalOpen);
  const [updateInfo, setUpdateInfo] = useState<service.UpdateInfo | null>(null);
  const [isOpen, setIsOpen] = useState(false);
  const [isManualOpen, setIsManualOpen] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const performCheck = useCallback(async (isManual = false) => {
    try {
      if (isManual) {
        toast.info('جاري التحقق من التحديثات ...');
      }
      const info = await CheckForUpdate();
      if (info && info.has_update) {
        setUpdateInfo(info);
        setIsManualOpen(isManual);
        setIsOpen(true);
      } else if (isManual) {
        toast.success('أنت على أحدث إصدار');
      }
    } catch (err) {
      logger.warn('Failed to check for updates:', err);
      if (isManual) {
        toast.error('تعذر الاتصال بخادم التحديثات. حاول لاحقاً.');
      }
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    performCheck(false);

    const handleManualCheck = () => performCheck(true);
    window.addEventListener(WORKSPACE_EVENTS.checkUpdates, handleManualCheck);

    const handleProgress = (data: unknown) => {
      let val: number | null = null;
      if (typeof data === 'number') {
        val = data;
      } else if (typeof data === 'string') {
        val = Number(data);
      } else if (typeof data === 'object' && data !== null) {
        const obj = data as Record<string, unknown>;
        if (typeof obj.percentage === 'number') val = obj.percentage;
        else if (typeof obj.progress === 'number') val = obj.progress;
        else if (typeof obj.data === 'number') val = obj.data;
        else if (Array.isArray(data) && typeof data[0] === 'number') val = data[0];
      }
      if (val !== null && !isNaN(val)) {
        setProgress(Math.min(100, Math.max(0, val)));
      }
    };

    const unsubProgress = EventsOn('update-progress', handleProgress);
    const unsubProgressMap = EventsOn('update:progress', handleProgress);

    return () => {
      window.removeEventListener(WORKSPACE_EVENTS.checkUpdates, handleManualCheck);
      // 🛡️ إلغاء الاشتراك بدالة الإرجاع المُنظَّمة لكل EventsOn — لا بـ
      // EventsOff العام الذي يقتطع مستمِعين لا يملكها هذا المكوّن (وقد
      // يبقي مستمعاً معلّقاً على حدث آخر يشاركه الاسم).
      if (typeof unsubProgress === 'function') unsubProgress();
      if (typeof unsubProgressMap === 'function') unsubProgressMap();
    };
  }, [performCheck]);

  // تصفير حالات التحميل عند إغلاق النافذة — إغلاق المستخدم أثناء التنزيل
  // كان يترك isDownloading/progress معلقة للجلسة التالية
  const handleOpenChange = useCallback((open: boolean) => {
    if (!open) {
      setIsManualOpen(false);
      setIsDownloading(false);
      setProgress(0);
      setError(null);
    }
    setIsOpen(open);
  }, []);

  if (!updateInfo) return null;

  const handleStartUpdate = async () => {
    setIsDownloading(true);
    setError(null);
    setProgress(0);

    try {
      // 🛡️ تفريغ مسودة الحفظ التلقائي قبل التثبيت: المثبِّت يُغلق العملية
      // بعد التحميل فلا مسار كتابة لاحق — بلا هذا التفريغ تُفقد تعديلات آخر
      // ثانيتين عند إعادة التشغيل للتحديث.
      await flushAutoSave();

      const url =
        updateInfo.download_url ||
        'https://github.com/wisam79/grido/releases/latest/download/GridoStudio-installer.exe';
      // signature يُمرّر دائماً (قد يكون فارغاً في إصدارات لم تُوقَّع بعد)؛
      // الخلفية تفرضه متى كان مفتاح عام مثبّتاً في البناء.
      await DownloadAndInstallUpdate(url, updateInfo.sha256 || '', updateInfo.signature || '');
    } catch (err: unknown) {
      logger.error('Failed to update:', err);
      const errMsg = toErrorMessage(err, 'فشل تحميل وتثبيت التحديث.');
      setError(errMsg);
    } finally {
      // 🛡️ M14: إعادة تعيين isDownloading دائماً عند انتهاء الوعد (نجاح/فشل) حتى لا تعلق النافذة غير قابلة للإغلاق
      setIsDownloading(false);
    }
  };

  const hasSha256 = Boolean(updateInfo.sha256 && updateInfo.sha256.trim().length > 0);
  const hasSignature = Boolean(updateInfo.signature && updateInfo.signature.trim().length > 0);

  return (
    <Dialog
      open={isOpen && (!accountModalOpen || isManualOpen)}
      onOpenChange={(open) => {
        if (isDownloading) return;
        handleOpenChange(open);
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        className="max-w-md bg-card border border-border/80 shadow-fluent-16 rounded-xl p-5 fluent-acrylic fluent-specular font-cairo"
        dir="rtl"
      >
        {/* الهيدر مع شارة التحديث الفاخرة وزر الإغلاق في شريط العنوان */}
        <DialogHeader className="space-y-1 text-start pb-2">
          <div className="flex items-center justify-between gap-3">
            <div className="flex flex-col min-w-0">
              <DialogTitle className="text-sm font-bold text-foreground truncate">
                تحديث جديد متوفر
              </DialogTitle>
            </div>
            {!isDownloading && <DialogCloseButton />}
          </div>
        </DialogHeader>

        <div className="space-y-3 my-1">
          {/* 1. بطاقة مقارنة الإصدارات الأنيقة */}
          <div className="flex items-center justify-between p-3 rounded-md bg-muted/40 dark:bg-muted/20 border border-border/70 fluent-specular">
            <div className="flex flex-col gap-0.5">
              <span className="text-micro text-muted-foreground font-semibold">الإصدار المثبت</span>
              <span className="font-mono text-xs text-foreground/80 font-bold bg-background/90 px-2 py-0.5 rounded-md border border-border/50 inline-block w-fit">
                {updateInfo.current_version || 'dev'}
              </span>
            </div>

            <div className="flex items-center justify-center w-7 h-7 rounded-full bg-accent-active border border-border/80 text-foreground shrink-0">
              <ArrowLeft className="w-3.5 h-3.5" weight="bold" />
            </div>

            <div className="flex flex-col items-end gap-0.5">
              <span className="text-micro text-muted-foreground font-bold">الإصدار الأحدث</span>
              <span className="font-mono text-xs text-primary-foreground font-bold bg-primary-action px-2.5 py-0.5 rounded-md shadow-xs shadow-primary/30 flex items-center gap-1">
                <Sparkle className="w-3 h-3" weight="fill" aria-hidden="true" />
                {updateInfo.latest_version}
              </span>
            </div>
          </div>

          {(hasSha256 || hasSignature) && !isDownloading && (
            <div
              data-testid="update-security-badge"
              className="flex items-center gap-1.5 text-micro text-muted-foreground px-1"
            >
              <ShieldCheck
                className="w-3.5 h-3.5 text-success shrink-0"
                weight="duotone"
                aria-hidden="true"
              />
              <span>
                {hasSha256 && hasSignature
                  ? 'التحقق الأمني: بصمة SHA-256 + توقيع Ed25519'
                  : hasSha256
                    ? 'التحقق الأمني: بصمة SHA-256'
                    : 'التحقق الأمني: توقيع Ed25519'}
              </span>
            </div>
          )}

          {/* 2. ملاحظات الإصدار المنسقة */}
          {updateInfo.release_notes && !isDownloading && (
            <div className="space-y-1.5">
              <span className="text-xs font-bold text-foreground flex items-center gap-1.5">
                <CheckCircle className="w-3.5 h-3.5 text-success shrink-0" weight="duotone" />
                <span>مميزات التحديث:</span>
              </span>
              <div className="bg-muted/30 dark:bg-muted/10 rounded-md p-3 max-h-36 overflow-y-auto border border-border/60 fluent-specular">
                <FormattedReleaseNotes notes={updateInfo.release_notes} />
              </div>
            </div>
          )}

          {/* 3. شريط تقدم التحميل التفاعلي */}
          {isDownloading && (
            <div className="p-3.5 rounded-md bg-muted/40 border border-border/70 space-y-2.5 motion-safe:animate-in motion-safe:fade-in motion-safe:duration-100 motion-reduce:transition-none">
              <div className="flex items-center justify-between text-xs font-semibold">
                <span className="text-foreground flex items-center gap-2">
                  <Spinner className="w-3.5 h-3.5 text-primary shrink-0" size={14} />
                  <span>
                    {progress >= 100 ? 'جاري التحقق وتثبيت التحديث ...' : 'جاري تحميل التحديث ...'}
                  </span>
                </span>
                <span className="font-mono text-foreground font-bold text-xs">
                  {Math.round(progress)}%
                </span>
              </div>
              <div className="w-full bg-muted/70 rounded-full h-2 overflow-hidden relative">
                <div
                  className="bg-primary h-full transition-[width] duration-300 rounded-full"
                  style={{ width: `${Math.max(progress, 4)}%` }}
                />
              </div>
              <p className="text-micro text-muted-foreground text-center">
                سيُعاد تشغيل التطبيق تلقائياً
              </p>
            </div>
          )}

          {/* 4. رسالة الخطأ في حال الفشل مع زر التحميل اليدوي */}
          {error && (
            <div
              role="alert"
              className="p-3 text-xs text-destructive bg-destructive/10 rounded-md border border-destructive/20 font-medium flex items-start gap-2"
            >
              <WarningCircle className="w-4 h-4 shrink-0 mt-0.5" weight="fill" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}
        </div>

        {/* 5. أزرار الإجراءات السفلية */}
        <div className="flex items-center gap-2 pt-2 border-t border-border/60">
          {!isDownloading ? (
            <>
              {!error ? (
                <Button
                  onClick={handleStartUpdate}
                  className="flex-1 h-9 text-xs font-bold gap-2 rounded-md bg-primary-action text-primary-foreground hover:bg-primary-action-hover shadow-sm fluent-hover-lift cursor-pointer"
                >
                  <DownloadSimple className="w-4 h-4" weight="bold" aria-hidden="true" />
                  تثبيت التحديث
                </Button>
              ) : (
                <>
                  <Button
                    onClick={handleStartUpdate}
                    className="flex-1 h-9 text-xs font-bold gap-1.5 rounded-md bg-primary-action text-primary-foreground hover:bg-primary-action-hover shadow-sm cursor-pointer"
                  >
                    <ArrowsClockwise className="w-4 h-4" weight="bold" aria-hidden="true" />
                    إعادة المحاولة
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      const url = 'https://grido.cloud-ip.cc';
                      if (typeof BrowserOpenURL === 'function') {
                        BrowserOpenURL(url);
                      } else {
                        // noopener/noreferrer: لا يُمنح الموقع المفتوح مرجع نافذة التطبيق
                        window.open(url, '_blank', 'noopener,noreferrer');
                      }
                    }}
                    className="h-9 px-3 text-xs font-semibold gap-1.5 rounded-md hover:bg-muted/80 cursor-pointer"
                  >
                    <Globe className="w-4 h-4" weight="bold" aria-hidden="true" />
                    الموقع
                  </Button>
                </>
              )}
              <Button
                variant="outline"
                onClick={() => handleOpenChange(false)}
                className="h-9 px-4 text-xs font-semibold rounded-md hover:bg-muted/80 cursor-pointer"
              >
                إغلاق
              </Button>
            </>
          ) : (
            <div className="flex items-center justify-center w-full py-1 text-xs text-muted-foreground gap-2 font-medium">
              <Spinner className="w-4 h-4 text-primary" size={16} />
              <span>{progress >= 100 ? 'جاري تطبيق التحديث ...' : 'جاري تحميل التحديث ...'}</span>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
