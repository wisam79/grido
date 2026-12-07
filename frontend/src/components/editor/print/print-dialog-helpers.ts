import type { PrintJobStatus } from './use-print-export';
import type { SupportedPaperInfo } from '@bindings/grido/internal/core/domain';

/** مفتاح حفظ الطابعة المختارة بين الجلسات (هدف «الخصائص» والطباعة المباشرة). */
const PRINT_PRINTER_STORAGE_KEY = 'grido-print-selected-printer';

export function getPrintJobLabel(status: PrintJobStatus): string {
  switch (status.stage) {
    case 'resolving':
      return 'جاري التحقق من خطة الطابعة ...';
    case 'submitting':
      return status.printerName
        ? `جاري الإرسال إلى ${status.printerName} ...`
        : 'جاري الإرسال إلى الطابعة ...';
    case 'spooling':
      return status.spoolJobId
        ? `جاري الطباعة — المهمة #${status.spoolJobId}`
        : 'جاري المتابعة في طابور الطباعة ...';
    case 'saving':
      return 'جاري حفظ ملف PDF ...';
    default:
      return 'جاري تجهيز ورقة الطباعة ...';
  }
}

export function getPrintActionBusyLabel(status: PrintJobStatus): string {
  switch (status.stage) {
    case 'resolving':
      return 'جاري التحقق ...';
    case 'submitting':
      return 'جاري الإرسال ...';
    case 'spooling':
      return 'جاري الطباعة ...';
    case 'saving':
      return 'جاري الحفظ ...';
    default:
      return 'جاري التجهيز ...';
  }
}

export function readStoredPrinter(): string {
  try {
    return localStorage.getItem(PRINT_PRINTER_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function storePrinter(name: string): void {
  try {
    localStorage.setItem(PRINT_PRINTER_STORAGE_KEY, name);
  } catch {
    /* التخزين غير متاح — لا نُفشل الاختيار */
  }
}

export function getDriverPaperKey(p: SupportedPaperInfo): string {
  return `driver:${p.id}:${p.name}`;
}
