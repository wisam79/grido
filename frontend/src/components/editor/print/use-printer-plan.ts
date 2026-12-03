import { useEffect, useMemo, useRef, useState } from 'react';

import * as domain from '@bindings/grido/internal/core/domain';
import { ResolvePrinterPlan } from '@bindings/grido/internal/handlers/printhandler';

import { createLogger } from '@/lib/logger';

const logger = createLogger('use-printer-plan');
const PLAN_DEBOUNCE_MS = 120;

export interface UsePrinterPlanInput {
  enabled: boolean;
  printerName: string;
  formName?: string;
  paperId?: number;
  paperWidthMM: number;
  paperHeightMM: number;
  orientation: 'portrait' | 'landscape';
  borderless: boolean;
}

export interface PrinterPlanSummary {
  status: 'exact' | 'adjusted' | 'rejected';
  title: string;
  detail: string;
  printableAreaText?: string;
}

export function summarizePrinterPlan(
  plan: domain.PrinterPlanResult | null,
): PrinterPlanSummary | null {
  if (!plan) return null;

  const printableW = plan.printableWidthMM;
  const printableH = plan.printableHeightMM;
  const printableAreaText =
    typeof printableW === 'number' &&
    printableW > 0 &&
    typeof printableH === 'number' &&
    printableH > 0
      ? `${Math.round(printableW)} × ${Math.round(printableH)} مم`
      : undefined;

  if (!plan.success) {
    return {
      status: 'rejected',
      title: 'رفضت الطابعة إعدادات الورقة الحالية',
      detail: plan.error || plan.code || 'تحقّق من مقاس الورق المدعوم في خصائص الطابعة',
      printableAreaText,
    };
  }

  const scale = plan.scale;
  const hasScaleDown = typeof scale === 'number' && scale > 0 && scale < 0.995;
  const fallback = (plan.fallbackReason || '').trim();

  if (fallback || hasScaleDown) {
    const parts: string[] = [];
    if (plan.appliedFormName) {
      parts.push(`القالب الفعلي: ${plan.appliedFormName}`);
    }
    if (fallback) {
      parts.push(fallback);
    }
    if (hasScaleDown) {
      parts.push(`سيُصغّر المحتوى إلى ${Math.round(scale * 100)}٪`);
    }
    return {
      status: 'adjusted',
      title: 'ستعدّل الطابعة خطة الورقة قبل الطباعة',
      detail: parts.join(' — '),
      printableAreaText,
    };
  }

  return {
    status: 'exact',
    title: 'خطة الطابعة مطابقة للمقاس المطلوب',
    detail: plan.appliedFormName || '',
    printableAreaText,
  };
}

export function usePrinterPlan(input: UsePrinterPlanInput) {
  const {
    enabled,
    printerName,
    formName,
    paperId,
    paperWidthMM,
    paperHeightMM,
    orientation,
    borderless,
  } = input;

  const [plan, setPlan] = useState<domain.PrinterPlanResult | null>(null);
  const [isResolving, setIsResolving] = useState(false);
  const requestIdRef = useRef(0);

  useEffect(() => {
    const trimmedPrinter = printerName.trim();
    if (
      !enabled ||
      !trimmedPrinter ||
      paperWidthMM <= 0 ||
      paperHeightMM <= 0 ||
      typeof ResolvePrinterPlan !== 'function'
    ) {
      requestIdRef.current += 1;
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPlan(null);
      setIsResolving(false);
      return;
    }

    const requestId = ++requestIdRef.current;
    let cancelled = false;

    const timer = setTimeout(() => {
      if (cancelled || requestId !== requestIdRef.current) return;
      setIsResolving(true);
      const request = domain.PrinterPlanRequest.createFrom({
        printerName: trimmedPrinter,
        formName,
        paperId,
        paperWidthMM,
        paperHeightMM,
        orientation,
        borderless,
      });

      Promise.resolve(ResolvePrinterPlan(request))
        .then((result) => {
          if (cancelled || requestId !== requestIdRef.current) return;
          setPlan(result ?? null);
        })
        .catch((err) => {
          if (cancelled || requestId !== requestIdRef.current) return;
          logger.debug('Preflight ResolvePrinterPlan failed:', err);
          setPlan(null);
        })
        .finally(() => {
          if (!cancelled && requestId === requestIdRef.current) {
            setIsResolving(false);
          }
        });
    }, PLAN_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    enabled,
    printerName,
    formName,
    paperId,
    paperWidthMM,
    paperHeightMM,
    orientation,
    borderless,
  ]);

  const summary = useMemo(() => summarizePrinterPlan(plan), [plan]);

  return useMemo(
    () => ({
      plan,
      summary,
      isResolving,
    }),
    [plan, summary, isResolving],
  );
}
