import { Component, lazy, Suspense, useRef, useState } from 'react';

import { CrashRecoveryDialog } from '@/components/crash-recovery-dialog';
import { KeyboardShortcutsDialog } from '@/components/editor/dialogs/keyboard-shortcuts-dialog';
import { StickerStudioHost } from '@/components/editor/dialogs/sticker-studio-host';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import {
  notifyFreeformTemplateSaved,
  setFreeformDialogOpen,
  useFreeformDialogState,
} from '@/features/freeform-collage/lib/freeform-dialog-state';
import { isModalActive } from '@/hooks/use-keyboard-shortcuts';
import { createLogger } from '@/lib/logger';

import type { CrashReport } from '@bindings/grido/internal/service/models';
import type { ErrorInfo, ReactNode, RefObject } from 'react';

const log = createLogger('AppDialogsHost');

const ExportDialog = lazy(() =>
  import('@/components/editor/dialogs/export-dialog').then((module) => ({
    default: module.ExportDialog,
  })),
);

const PrintDialog = lazy(() =>
  import('@/components/editor/dialogs/print-dialog').then((module) => ({
    default: module.PrintDialog,
  })),
);

// محرر الكولاج الحر ثقيل (أدوات/قص/معاينة) ولا يلزم عند الإقلاع: يُحمَّل عند
// أول فتح فقط. يبقى مركّباً بعد ذلك حتى لا تُفقد حركة الإغلاق.
const FreeformCollageModal = lazy(() =>
  import('@/features/freeform-collage').then((module) => ({
    default: module.FreeformCollageModal,
  })),
);

interface LazyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Keep the workspace modal while its dialog chunk is pending or unavailable. */
export function DialogLazyFallback({
  open,
  onOpenChange,
  openerRef,
  failed = false,
}: LazyDialogProps & { openerRef: RefObject<HTMLElement | null>; failed?: boolean }) {
  const title = failed ? 'تعذّر تحميل النافذة' : 'جاري التحميل ...';
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        onOpenAutoFocus={() => {
          const active = document.activeElement;
          if (active instanceof HTMLElement && active !== document.body) openerRef.current = active;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          const opener = openerRef.current;
          // On a successful load, the real dialog owns focus, not the loading shell.
          if (
            document.activeElement === document.body &&
            !isModalActive() &&
            opener?.isConnected &&
            !opener.closest('[inert], [hidden], [aria-hidden="true"], :disabled')
          ) {
            opener.focus({ preventScroll: true });
          }
        }}
      >
        <DialogTitle className={failed ? undefined : 'sr-only'}>{title}</DialogTitle>
        {failed ? (
          <p role="alert" className="text-sm text-muted-foreground">
            تعذّر فتح النافذة. أعد تحميل التطبيق للمحاولة مجدداً.
          </p>
        ) : (
          <div role="status" aria-label={title} className="space-y-3">
            <Skeleton className="h-6 w-1/2" />
            <Skeleton className="h-3 w-3/4" />
            <div className="grid grid-cols-2 gap-2 pt-2">
              <Skeleton className="h-16 rounded-md" />
              <Skeleton className="h-16 rounded-md" />
            </div>
            <Skeleton className="h-8 w-full rounded-md" />
          </div>
        )}
        <DialogFooter>
          <DialogClose asChild>
            <Button variant="outline">{failed ? 'إغلاق' : 'إلغاء'}</Button>
          </DialogClose>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

class LazyDialogBoundary extends Component<{ fallback: ReactNode; children: ReactNode }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    log.error('Failed to render a workspace dialog:', error, info.componentStack);
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}

function WorkspaceLazyDialog({
  open,
  onOpenChange,
  children,
}: LazyDialogProps & { children: ReactNode }) {
  const [mounted, setMounted] = useState(open);
  const openerRef = useRef<HTMLElement | null>(null);
  // Load on first open, then leave the dialog mounted for its exit animation.
  if (open && !mounted) setMounted(true);
  if (!mounted) return null;

  const fallbackProps = { open, onOpenChange, openerRef };
  return (
    <LazyDialogBoundary fallback={<DialogLazyFallback {...fallbackProps} failed />}>
      <Suspense fallback={<DialogLazyFallback {...fallbackProps} />}>{children}</Suspense>
    </LazyDialogBoundary>
  );
}

export interface AppDialogsHostProps {
  exportOpen: boolean;
  onExportOpenChange: (open: boolean) => void;
  printOpen: boolean;
  onPrintOpenChange: (open: boolean) => void;
  crashReport: CrashReport | null;
  onRecoverCrash: () => Promise<void>;
  onDismissCrash: () => Promise<void>;
}

export function AppDialogsHost({
  exportOpen,
  onExportOpenChange,
  printOpen,
  onPrintOpenChange,
  crashReport,
  onRecoverCrash,
  onDismissCrash,
}: AppDialogsHostProps) {
  const freeformOpen = useFreeformDialogState((state) => state.open);

  return (
    <>
      <WorkspaceLazyDialog open={freeformOpen} onOpenChange={setFreeformDialogOpen}>
        <FreeformCollageModal
          open={freeformOpen}
          onOpenChange={setFreeformDialogOpen}
          onTemplateSaved={notifyFreeformTemplateSaved}
        />
      </WorkspaceLazyDialog>

      <WorkspaceLazyDialog open={exportOpen} onOpenChange={onExportOpenChange}>
        <ExportDialog open={exportOpen} onOpenChange={onExportOpenChange} />
      </WorkspaceLazyDialog>

      <WorkspaceLazyDialog open={printOpen} onOpenChange={onPrintOpenChange}>
        <PrintDialog open={printOpen} onOpenChange={onPrintOpenChange} />
      </WorkspaceLazyDialog>

      <StickerStudioHost />
      <CrashRecoveryDialog
        open={crashReport !== null}
        report={crashReport}
        onRecover={onRecoverCrash}
        onDismiss={onDismissCrash}
      />

      <KeyboardShortcutsDialog />
    </>
  );
}
