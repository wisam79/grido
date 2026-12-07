import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogCloseButton,
} from '@/components/ui/dialog';
import { Warning } from '@/components/ui/icons';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';

import type { domain } from '../../../../wailsjs/go/models';

export interface ProjectsDialogModalsProps {
  deleteId: string | null;
  onCloseDelete: () => void;
  onConfirmDelete: () => void;
  pendingLoadProject: domain.Project | null;
  onClosePendingLoad: () => void;
  onConfirmPendingLoad: (project: domain.Project) => void;
  importPath: string | null;
  onCloseImport: () => void;
  importMode: 'merge' | 'overwrite';
  onChangeImportMode: (mode: 'merge' | 'overwrite') => void;
  onConfirmImport: () => void;
  isOperationActive: boolean;
  resetConfirmOpen: boolean;
  onChangeResetConfirm: (open: boolean) => void;
  onConfirmReset: () => void;
}

/** الحوارات الفرعية لتأكيدات الحذف والتحميل والاستيراد والتهيئة في مكتبة المشاريع. */
export function ProjectsDialogModals({
  deleteId,
  onCloseDelete,
  onConfirmDelete,
  pendingLoadProject,
  onClosePendingLoad,
  onConfirmPendingLoad,
  importPath,
  onCloseImport,
  importMode,
  onChangeImportMode,
  onConfirmImport,
  isOperationActive,
  resetConfirmOpen,
  onChangeResetConfirm,
  onConfirmReset,
}: ProjectsDialogModalsProps) {
  return (
    <>
      <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && onCloseDelete()}>
        <AlertDialogContent
          dir="rtl"
          className="rounded-xl border border-border/80 dark:border-white/10 shadow-fluent-16 bg-card"
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="font-cairo text-start">حذف المشروع</AlertDialogTitle>
            <AlertDialogDescription className="font-cairo text-start text-xs">
              سيتم حذف المشروع نهائياً. متابعة؟
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="font-cairo">
            <AlertDialogCancel className="font-cairo h-8 px-4 text-xs font-semibold rounded-md">
              إلغاء
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={onConfirmDelete}
              className="bg-destructive-action hover:bg-destructive-action-hover text-destructive-foreground font-cairo h-8 px-4 text-xs font-semibold rounded-md shadow-xs"
            >
              حذف
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 🛡️ تأكيد استبدال عمل غير محفوظ قبل تحميل مشروع من المكتبة */}
      <AlertDialog
        open={!!pendingLoadProject}
        onOpenChange={(open) => !open && onClosePendingLoad()}
      >
        <AlertDialogContent
          dir="rtl"
          className="rounded-xl border border-border/80 dark:border-white/10 shadow-fluent-16 bg-card"
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="font-cairo text-start">تحميل مشروع آخر</AlertDialogTitle>
            <AlertDialogDescription className="font-cairo text-start text-xs">
              لديك عمل غير محفوظ في مساحة العمل. تحميل «{pendingLoadProject?.name}» سيستبدله
              نهائياً. متابعة؟
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="font-cairo">
            <AlertDialogCancel className="font-cairo h-8 px-4 text-xs font-semibold rounded-md">
              إلغاء
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingLoadProject) onConfirmPendingLoad(pendingLoadProject);
              }}
              className="bg-destructive-action hover:bg-destructive-action-hover text-destructive-foreground font-cairo h-8 px-4 text-xs font-semibold rounded-md shadow-xs"
            >
              تحميل واستبدال
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* تأكيد الاستيراد وخيارات الدمج/الاستبدال */}
      <Dialog open={importPath !== null} onOpenChange={(next) => !next && onCloseImport()}>
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          className="sm:max-w-[400px] p-5 sm:p-6 rounded-xl bg-card border border-border/80 dark:border-white/10 shadow-fluent-16"
          dir="rtl"
        >
          <DialogHeader className="border-b border-border/40 pb-2.5">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <DialogTitle className="font-cairo text-sm font-bold text-foreground">
                  استيراد المشاريع
                </DialogTitle>
              </div>
              <DialogCloseButton />
            </div>
          </DialogHeader>
          <div className="space-y-4 py-2 font-cairo">
            <p className="text-xs text-muted-foreground">
              اختر طريقة الاستيراد. سيُفحص الملف قبل أي تغيير.
            </p>
            <RadioGroup
              value={importMode}
              onValueChange={(val: string) => onChangeImportMode(val as 'merge' | 'overwrite')}
              className="space-y-2"
            >
              <div className="flex items-center space-x-reverse space-x-2 border border-border/60 rounded-md p-3 hover:bg-accent/40 cursor-pointer fluent-specular transition-colors">
                <RadioGroupItem value="merge" id="r-merge" />
                <Label htmlFor="r-merge" className="cursor-pointer flex-1 space-y-0.5">
                  <div className="font-semibold text-xs text-foreground">دمج المشاريع</div>
                  <div className="text-micro text-muted-foreground">
                    إضافة الجديد وتحديث المتشابه
                  </div>
                </Label>
              </div>
              <div className="flex items-center space-x-reverse space-x-2 border rounded-md p-3 hover:bg-accent/40 cursor-pointer border-destructive/20 hover:border-destructive/30 transition-colors">
                <RadioGroupItem value="overwrite" id="r-overwrite" />
                <Label htmlFor="r-overwrite" className="cursor-pointer flex-1 space-y-0.5">
                  <div className="font-semibold text-xs text-destructive">استبدال بالكامل</div>
                  <div className="text-micro text-muted-foreground">
                    مسح الكل واستبداله بمحتويات الملف
                  </div>
                </Label>
              </div>
            </RadioGroup>
            <DialogFooter className="flex justify-end gap-2 pt-2">
              <Button
                variant="ghost"
                onClick={onCloseImport}
                className="h-8 px-4 text-xs font-semibold rounded-md"
              >
                إلغاء
              </Button>
              <Button
                onClick={onConfirmImport}
                disabled={isOperationActive}
                className="h-8 px-4 text-xs font-semibold rounded-md shadow-xs bg-primary-action hover:bg-primary-action-hover text-primary-foreground"
              >
                استيراد
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {/* تأكيد التهيئة ومسح قاعدة البيانات */}
      <AlertDialog open={resetConfirmOpen} onOpenChange={onChangeResetConfirm}>
        <AlertDialogContent
          dir="rtl"
          className="rounded-xl border border-border/80 dark:border-white/10 shadow-fluent-16 bg-card"
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="font-cairo text-start flex items-center gap-2 text-destructive text-sm font-bold">
              <Warning className="w-4 h-4 shrink-0" weight="duotone" />
              <span>تهيئة مكتبة المشاريع</span>
            </AlertDialogTitle>
            <AlertDialogDescription className="font-cairo text-start text-xs">
              سيتم حذف جميع المشاريع نهائياً. متابعة؟
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="font-cairo">
            <AlertDialogCancel className="font-cairo h-8 px-4 text-xs font-semibold rounded-md">
              إلغاء
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={onConfirmReset}
              className="bg-destructive-action hover:bg-destructive-action-hover text-destructive-foreground font-cairo h-8 px-4 text-xs font-semibold rounded-md shadow-xs"
            >
              حذف الكل
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
