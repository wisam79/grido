import React, { useState } from 'react';
import { toast } from 'sonner';
import { useShallow } from 'zustand/react/shallow';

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
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import {
  Image,
  Images,
  FolderOpen,
  Folders,
  FloppyDisk,
  Export,
  Printer,
  Broom,
  ArrowUUpLeft,
  ArrowUUpRight,
  ArrowClockwise,
  Copy,
  Trash,
  SelectionAll,
  MagnifyingGlass,
  MagnifyingGlassPlus,
  MagnifyingGlassMinus,
  Ruler,
  SquaresFour,
  Eye,
  SidebarSimple,
  SlidersHorizontal,
  Scissors,
  ShieldCheck,
  Sparkle,
  SealCheck,
  Question,
  Info,
  DeviceMobileCamera,
  Check,
} from '@/components/ui/icons';
import {
  autoFitZoomStore,
  fitWidthZoomStore,
  fitZoomStore,
  resetZoomStore,
  zoomInStore,
  zoomOutStore,
} from '@/hooks/use-canvas-zoom';
import { buildCollageInsertPlan } from '@/lib/canvas/collage-insert';
import { resolveImageAspectRatio } from '@/lib/canvas/image-dimensions';
import { useEditorStore } from '@/lib/editor-store';
import { openDirectoryImageDialog } from '@/lib/io/file-dialog-utils';
import { createLogger } from '@/lib/logger';
import { toErrorMessage } from '@/lib/wails-error';
import { WORKSPACE_EVENTS } from '@/lib/workspace-events';

import {
  GetMediaStorageStats,
  CleanUnusedMediaNow,
  EmptyMediaTrash,
} from '../../../../wailsjs/go/main/App';

const logger = createLogger('desktop-menu-bar');

function MenuBarDropdown({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2.5 text-xs font-semibold text-foreground/80 hover:text-foreground hover:bg-muted/80 data-[state=open]:bg-muted data-[state=open]:text-foreground rounded-md transition-colors cursor-pointer"
        >
          {label}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-48 font-cairo [direction:rtl] rounded-lg bg-popover text-popover-foreground border border-border shadow-fluent-16 fluent-specular p-1"
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const DesktopMenuBar = React.memo(function DesktopMenuBar() {
  const {
    mode,
    setMode,
    undo,
    redo,
    canUndo,
    canRedo,
    hasSelection,
    hasUserGuides,
    moveSlotContentsBatch,
    updateSlotsBatch,
    setSelectedIds,
    pushHistory,
    duplicateElement,
    duplicateElements,
    removeElement,
    removeElements,
    selectAllElements,
    selectElement,
    showRuler,
    setShowRuler,
    showGrid,
    setShowGrid,
    collageShowCutLines,
    setCollageShowCutLines,
    canvasWidth,
    canvasHeight,
    setCanvasSize,
    addImageElementsBatch,
    setAccountModalOpen,
    showUserGuides,
    setShowUserGuides,
    clearUserGuides,
  } = useEditorStore(
    useShallow((state) => {
      let hasSel = false;
      if (state.mode === 'collage') {
        const ids =
          state.selectedIds.length > 0
            ? state.selectedIds
            : state.selectedId
              ? [state.selectedId]
              : [];
        hasSel =
          ids.length > 0 &&
          state.slots.some((slot) => ids.includes(slot.id) && Boolean(slot.imageSrc));
      } else {
        hasSel = Boolean(state.selectedId) || state.selectedIds.length > 0;
      }
      return {
        mode: state.mode,
        setMode: state.setMode,
        undo: state.undo,
        redo: state.redo,
        canUndo: state.historyIndex > 0,
        canRedo: state.historyIndex < state.history.length - 1,
        hasSelection: hasSel,
        hasUserGuides: state.userGuides.length > 0,
        moveSlotContentsBatch: state.moveSlotContentsBatch,
        updateSlotsBatch: state.updateSlotsBatch,
        setSelectedIds: state.setSelectedIds,
        pushHistory: state.pushHistory,
        duplicateElement: state.duplicateElement,
        duplicateElements: state.duplicateElements,
        removeElement: state.removeElement,
        removeElements: state.removeElements,
        selectAllElements: state.selectAllElements,
        selectElement: state.selectElement,
        showRuler: state.showRuler,
        setShowRuler: state.setShowRuler,
        showGrid: state.showGrid,
        setShowGrid: state.setShowGrid,
        collageShowCutLines: state.collageShowCutLines,
        setCollageShowCutLines: state.setCollageShowCutLines,
        canvasWidth: state.canvasWidth,
        canvasHeight: state.canvasHeight,
        setCanvasSize: state.setCanvasSize,
        addImageElementsBatch: state.addImageElementsBatch,
        setAccountModalOpen: state.setAccountModalOpen,
        showUserGuides: state.showUserGuides,
        setShowUserGuides: state.setShowUserGuides,
        clearUserGuides: state.clearUserGuides,
      };
    }),
  );

  // Handle open directory directly
  const handleOpenDirectory = async () => {
    try {
      const paths = await openDirectoryImageDialog();
      if (paths && paths.length > 0) {
        const freshState = useEditorStore.getState();
        if (freshState.mode === 'collage') {
          const plan = buildCollageInsertPlan(freshState.slots, paths, { scope: 'empty' });
          await freshState.setSlotImagesBatch(plan.assignments, paths[0] || null);
          if (plan.remaining.length > 0) freshState.appendPendingCollageImages(plan.remaining);
          toast.success(
            plan.remaining.length > 0
              ? `أُدرجت ${plan.assignments.length} · بقيت ${plan.remaining.length}`
              : `أُدرجت ${plan.assignments.length} صورة إلى خانات الكولاج`,
          );
        } else {
          const items: { src: string; aspectRatio: number }[] = [];
          for (const p of paths) {
            const aspect = await resolveImageAspectRatio(p);
            items.push({ src: p, aspectRatio: aspect });
          }
          addImageElementsBatch(items);
          toast.success(`تم استيراد وتوزيع ${items.length} صورة من المجلد`);
        }
      }
    } catch (e) {
      logger.error(e);
      toast.error(toErrorMessage(e, 'فشل استيراد المجلد'));
    }
  };

  const handleToggleOrientation = () => {
    setCanvasSize(canvasHeight, canvasWidth);
  };

  const handleCleanMediaCache = async () => {
    try {
      const stats = await GetMediaStorageStats();
      const mb = ((stats?.totalBytes || 0) / (1024 * 1024)).toFixed(1);
      const res = await CleanUnusedMediaNow();
      const movedMb = ((res?.freedBytes || 0) / (1024 * 1024)).toFixed(1);
      const movedCount = res?.cleanedCount || 0;
      if (movedCount === 0) {
        toast.info(`كافة وسائط التطبيق (${mb} ميجابايت) قيد الاستخدام في مشاريعك`);
        return;
      }
      toast.success(
        `تم نقل ${movedCount} ملف غير مستخدم (${movedMb} ميجابايت) إلى سلة وسائط التطبيق`,
      );
    } catch (e) {
      logger.error('Failed to cleanup unused media:', e);
      toast.error(`حدث خطأ أثناء تنظيف كاش الوسائط: ${toErrorMessage(e, 'تعذر إتمام العملية')}`);
    }
  };

  const [emptyTrashDialogOpen, setEmptyTrashDialogOpen] = useState(false);
  const [trashStats, setTrashStats] = useState<{ count: number; mb: string } | null>(null);
  const [isClearingTrash, setIsClearingTrash] = useState(false);

  const handleRequestEmptyMediaTrash = async () => {
    try {
      const stats = await GetMediaStorageStats();
      const trashMb = ((stats.trashTotalBytes || 0) / (1024 * 1024)).toFixed(1);
      const trashCount = stats.trashCount || 0;

      if (trashCount === 0) {
        toast.info('سلة وسائط التطبيق فارغة بالفعل');
        return;
      }

      setTrashStats({ count: trashCount, mb: trashMb });
      setEmptyTrashDialogOpen(true);
    } catch (e) {
      logger.error('Failed to inspect media trash stats:', e);
      toast.error(`حدث خطأ أثناء فحص سلة الوسائط: ${toErrorMessage(e, 'تعذر قراءة بيانات السلة')}`);
    }
  };

  const handleConfirmEmptyTrash = async () => {
    setIsClearingTrash(true);
    try {
      const res = await EmptyMediaTrash();
      const freedMb = (((res?.freedBytes as number) || 0) / (1024 * 1024)).toFixed(1);
      toast.success(
        `تم إفراغ سلة الوسائط نهائياً — حُذف ${(res?.deletedCount as number) || 0} ملف واستُعيد ${freedMb} ميجابايت`,
      );
      setEmptyTrashDialogOpen(false);
    } catch (e) {
      logger.error('Failed to empty media trash:', e);
      toast.error(`حدث خطأ أثناء إفراغ سلة الوسائط: ${toErrorMessage(e, 'تعذر إفراغ السلة')}`);
    } finally {
      setIsClearingTrash(false);
    }
  };

  return (
    <div className="flex items-center gap-1 select-none font-cairo">
      {/* 1. قائمة ملف (File) */}
      <MenuBarDropdown label="ملف">
        <DropdownMenuItem
          onClick={() => window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.openFileDialog))}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <Image className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">إدراج صورة</span>
          <span className="text-mini font-mono text-muted-foreground ms-auto">Ctrl+O</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() =>
            window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.openBatchInsertDialog))
          }
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <Images className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">إدراج دفعة</span>
          <span className="text-mini font-mono text-muted-foreground ms-auto">Ctrl+Shift+O</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() => window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.openPhoneBridge))}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <DeviceMobileCamera className="w-4 h-4 text-muted-foreground" weight="duotone" />
          <span className="font-medium">كاميرا الهاتف</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={handleOpenDirectory}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <FolderOpen className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium">استيراد مجلد</span>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent(WORKSPACE_EVENTS.openProjectsDialog, { detail: { tab: 'save' } }),
            )
          }
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5 flex items-center justify-between"
        >
          <div className="flex items-center gap-2.5">
            <FloppyDisk className="w-4 h-4 text-muted-foreground" weight="duotone" />
            <span className="font-medium">حفظ المشروع</span>
          </div>
          <span aria-hidden="true" className="text-mini font-mono text-muted-foreground ms-auto">
            Ctrl+S
          </span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() =>
            window.dispatchEvent(
              new CustomEvent(WORKSPACE_EVENTS.openProjectsDialog, { detail: { tab: 'list' } }),
            )
          }
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <Folders className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium">مكتبة المشاريع</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() => window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.openExportDialog))}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <Export className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">تصدير</span>
          <span aria-hidden="true" className="text-mini font-mono text-muted-foreground ms-auto">
            Ctrl+E
          </span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() => window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.openPrintDialog))}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <Printer className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">طباعة</span>
          <span aria-hidden="true" className="text-mini font-mono text-muted-foreground ms-auto">
            Ctrl+P
          </span>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onClick={() =>
            // 🛡️ نفس قناة الشريط (`grido:clear-canvas-request`): المسار القديم
            // كان يستدعي reset() مباشرة فيتجاوز نافذة التأكيد ولا يمسح مسودة
            // الحفظ التلقائي — قائمة الشريط تُملكها ToolbarFileOps وحدها.
            window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.clearCanvasRequest))
          }
          className="gap-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive cursor-pointer rounded-md py-1.5"
        >
          <Broom className="w-4 h-4" />
          <span className="font-medium">مسح مساحة العمل</span>
        </DropdownMenuItem>
      </MenuBarDropdown>

      {/* 2. قائمة تحرير (Edit) */}
      <MenuBarDropdown label="تحرير">
        <DropdownMenuItem
          disabled={!canUndo}
          onClick={undo}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <ArrowUUpLeft className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">تراجع</span>
          <span aria-hidden="true" className="text-mini font-mono text-muted-foreground ms-auto">
            Ctrl+Z
          </span>
        </DropdownMenuItem>

        <DropdownMenuItem
          disabled={!canRedo}
          onClick={redo}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <ArrowUUpRight className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">إعادة</span>
          <span aria-hidden="true" className="text-mini font-mono text-muted-foreground ms-auto">
            Ctrl+Y
          </span>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          disabled={!hasSelection}
          onClick={() => {
            const state = useEditorStore.getState();
            const liveSelectedIds =
              state.selectedIds.length > 0
                ? state.selectedIds
                : state.selectedId
                  ? [state.selectedId]
                  : [];
            if (state.mode === 'collage') {
              const emptySlots = state.slots.filter((s) => !s.imageSrc);
              if (emptySlots.length === 0) {
                toast.info('لا توجد خانات فارغة متاحة لتكرار الصورة');
                return;
              }
              const sourceSlots = liveSelectedIds
                .map((id) => state.slots.find((s) => s.id === id))
                .filter((s): s is NonNullable<typeof s> => Boolean(s?.imageSrc));
              moveSlotContentsBatch(
                sourceSlots.slice(0, emptySlots.length).map((src, index) => ({
                  slotId: emptySlots[index].id,
                  sourceSlotId: src.id,
                })),
              );
              return;
            }
            if (liveSelectedIds.length === 1) duplicateElement(liveSelectedIds[0]);
            else if (liveSelectedIds.length > 1) duplicateElements(liveSelectedIds);
          }}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <Copy className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">تكرار</span>
          <span aria-hidden="true" className="text-mini font-mono text-muted-foreground ms-auto">
            Ctrl+D
          </span>
        </DropdownMenuItem>

        <DropdownMenuItem
          disabled={!hasSelection}
          onClick={() => {
            const state = useEditorStore.getState();
            const targetIds =
              state.selectedIds.length > 0
                ? state.selectedIds
                : state.selectedId
                  ? [state.selectedId]
                  : [];
            if (state.mode === 'collage') {
              const filledIds = targetIds.filter((id) =>
                Boolean(state.slots.find((slot) => slot.id === id)?.imageSrc),
              );
              if (filledIds.length === 0) return;
              updateSlotsBatch(filledIds, {
                imageSrc: undefined,
                originalImageSrc: undefined,
              });
              pushHistory();
              return;
            }
            const { elements } = state;
            const lockedCount = targetIds.filter(
              (id) => elements.find((el) => el.id === id)?.locked,
            ).length;
            const removableIds = targetIds.filter(
              (id) => !elements.find((el) => el.id === id)?.locked,
            );

            if (removableIds.length === 0 && lockedCount > 0) {
              toast.info('العناصر المحددة مقفلة — ألغِ قفلها أولاً للحذف');
              return;
            }
            if (lockedCount > 0) {
              toast.info('تجاهلنا العناصر المقفلة وحذفنا غير المقفلة فقط');
            }
            if (removableIds.length === 1) {
              removeElement(removableIds[0]);
            } else if (removableIds.length > 1) {
              removeElements(removableIds);
            }
          }}
          className="gap-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive cursor-pointer rounded-md py-1.5"
        >
          <Trash className="w-4 h-4" />
          <span className="font-medium flex-1">حذف</span>
          <span aria-hidden="true" className="text-mini font-mono text-destructive ms-auto">
            Del
          </span>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onClick={() => {
            if (mode === 'collage') {
              const { slots: latestSlots } = useEditorStore.getState();
              if (latestSlots.length > 0) {
                setSelectedIds(latestSlots.map((slot) => slot.id));
              }
              return;
            }
            selectAllElements();
          }}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <SelectionAll className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">تحديد الكل</span>
          <span aria-hidden="true" className="text-mini font-mono text-muted-foreground ms-auto">
            Ctrl+A
          </span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() => selectElement(null)}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <span className="font-medium">إلغاء التحديد</span>
        </DropdownMenuItem>
      </MenuBarDropdown>

      {/* 3. قائمة عرض (View) */}
      <MenuBarDropdown label="عرض">
        {/* مدخل لوحة الأدوات — نفس الحدث والاختصار والمصدر الوحيد (Ctrl+K) */}
        <DropdownMenuItem
          onClick={() => window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.openToolLauncher))}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <MagnifyingGlass className="w-4 h-4 text-muted-foreground" weight="duotone" />
          <span className="font-medium flex-1">لوحة الأدوات</span>
          <span aria-hidden="true" className="ms-auto text-mini font-mono text-muted-foreground">
            Ctrl+K
          </span>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onClick={zoomInStore}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <MagnifyingGlassPlus className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">تكبير</span>
          <span aria-hidden="true" className="ms-auto text-mini font-mono text-muted-foreground">
            Ctrl++
          </span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={zoomOutStore}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <MagnifyingGlassMinus className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">تصغير</span>
          <span aria-hidden="true" className="ms-auto text-mini font-mono text-muted-foreground">
            Ctrl+-
          </span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={resetZoomStore}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <span className="font-medium flex-1">إعادة الملاءمة إلى 100%</span>
          <span aria-hidden="true" className="ms-auto text-mini font-mono text-muted-foreground">
            Ctrl+1
          </span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={fitZoomStore}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <span className="font-medium flex-1">ملاءمة الكل</span>
          <span aria-hidden="true" className="ms-auto text-mini font-mono text-muted-foreground">
            Ctrl+0
          </span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={fitWidthZoomStore}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <span className="font-medium flex-1">ملاءمة العرض</span>
          <span aria-hidden="true" className="ms-auto text-mini font-mono text-muted-foreground">
            Ctrl+Shift+0
          </span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={autoFitZoomStore}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <span className="font-medium">ملاءمة تلقائية</span>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onClick={() => setShowRuler(!showRuler)}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <Ruler className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">المساطر</span>
          {showRuler && <Check weight="bold" className="w-3.5 h-3.5 text-primary shrink-0" />}
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() => setShowGrid(!showGrid)}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <SquaresFour className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">الشبكة</span>
          {showGrid && <Check weight="bold" className="w-3.5 h-3.5 text-primary shrink-0" />}
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() => setShowUserGuides(!showUserGuides)}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <Eye className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">الخطوط الإرشادية</span>
          {showUserGuides && <Check weight="bold" className="w-3.5 h-3.5 text-primary shrink-0" />}
        </DropdownMenuItem>

        {hasUserGuides && (
          <DropdownMenuItem
            onClick={clearUserGuides}
            className="gap-2.5 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive cursor-pointer rounded-md py-1.5"
          >
            <Trash className="w-4 h-4" />
            <span className="font-medium">مسح الخطوط</span>
          </DropdownMenuItem>
        )}

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onClick={() => window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.toggleRightSidebar))}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <SidebarSimple className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">القوالب</span>
          <span aria-hidden="true" className="ms-auto text-mini font-mono text-muted-foreground">
            Ctrl+B
          </span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() => window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.toggleLeftSidebar))}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <SlidersHorizontal className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">الخصائص</span>
          <span className="ms-auto text-mini font-mono text-muted-foreground">Ctrl+Shift+B</span>
        </DropdownMenuItem>
      </MenuBarDropdown>

      {/* 4. قائمة كولاج (Collage) */}
      <MenuBarDropdown label="كولاج">
        <DropdownMenuItem
          onClick={() => setMode('collage')}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <SquaresFour weight={mode === 'collage' ? 'fill' : 'regular'} />
          <span className="font-medium flex-1">كولاج شبكي</span>
          {mode === 'collage' && <Check weight="bold" className="w-4 h-4" />}
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() => setMode('single')}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <Image weight={mode === 'single' ? 'fill' : 'regular'} />
          <span className="font-medium flex-1">وضع حر</span>
          {mode === 'single' && <Check weight="bold" className="w-4 h-4" />}
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onClick={handleToggleOrientation}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <ArrowClockwise className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium">تدوير الورقة</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() => setCollageShowCutLines(!collageShowCutLines)}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <Scissors className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">علامات القص</span>
          {collageShowCutLines && (
            <Check weight="bold" className="w-3.5 h-3.5 text-primary shrink-0" />
          )}
        </DropdownMenuItem>
      </MenuBarDropdown>

      {/* 5. قائمة أدوات (Tools) */}
      <MenuBarDropdown label="أدوات">
        <DropdownMenuItem
          onClick={() => setAccountModalOpen(true)}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <ShieldCheck className="w-4 h-4 text-success" weight="duotone" />
          <span className="font-medium flex-1">الترخيص</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() =>
            window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.openBatchInsertDialog))
          }
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <Sparkle className="w-4 h-4" weight="duotone" />
          <span className="font-medium flex-1">معالجة الدفعات</span>
          <span className="text-micro font-mono text-muted-foreground/80">Pro</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() => window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.openStickersDialog))}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <SealCheck className="w-4 h-4" weight="duotone" />
          <span className="font-medium flex-1">استوديو الملصقات</span>
        </DropdownMenuItem>

        <DropdownMenuSeparator />

        <DropdownMenuItem
          onClick={handleCleanMediaCache}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5 text-muted-foreground hover:text-foreground"
        >
          <Broom className="w-4 h-4" />
          <span className="font-medium flex-1">تنظيف كاش الوسائط</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={handleRequestEmptyMediaTrash}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5 text-destructive hover:text-destructive"
        >
          <Trash className="w-4 h-4" />
          <span className="font-medium flex-1">إفراغ سلة وسائط التطبيق</span>
        </DropdownMenuItem>
      </MenuBarDropdown>

      {/* 6. قائمة مساعدة (Help) */}
      <MenuBarDropdown label="مساعدة">
        <DropdownMenuItem
          onClick={() => window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.openShortcuts))}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <Question className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium flex-1">الاختصارات</span>
          <span className="ms-auto text-mini font-mono text-muted-foreground">Ctrl+/</span>
        </DropdownMenuItem>

        <DropdownMenuItem
          onClick={() => window.dispatchEvent(new CustomEvent(WORKSPACE_EVENTS.checkUpdates))}
          className="gap-2.5 text-xs cursor-pointer rounded-md py-1.5"
        >
          <Info className="w-4 h-4 text-muted-foreground" />
          <span className="font-medium">التحديثات</span>
        </DropdownMenuItem>
      </MenuBarDropdown>

      {/* حوار تأكيد إفراغ سلة الوسائط الأصيل وفق Fluent 2 */}
      <AlertDialog
        open={emptyTrashDialogOpen}
        onOpenChange={(open) => {
          if (isClearingTrash && !open) return;
          setEmptyTrashDialogOpen(open);
        }}
      >
        <AlertDialogContent
          dir="rtl"
          className="font-cairo border border-border bg-popover/95 backdrop-blur-xl shadow-fluent-16 p-6 max-w-md"
        >
          <AlertDialogHeader>
            <AlertDialogTitle className="text-start text-base font-bold flex items-center gap-2">
              <Trash className="w-5 h-5 text-destructive" />
              <span>إفراغ سلة وسائط التطبيق نهائياً</span>
            </AlertDialogTitle>
            <AlertDialogDescription className="text-start text-xs text-muted-foreground leading-relaxed pt-2">
              هل أنت متأكد من رغبتك في إفراغ السلة نهائياً؟
              <br />
              سيُحذف{' '}
              <strong className="text-foreground font-bold font-mono">
                {trashStats?.count ?? 0}
              </strong>{' '}
              ملف وسائط غير مستخدم، وتُحرَّر مساحة{' '}
              <strong className="text-foreground font-bold font-mono">
                {trashStats?.mb ?? '0'} ميجابايت
              </strong>{' '}
              من القرص. لا يمكن التراجع عن هذا الإجراء.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter className="gap-2 pt-4">
            <AlertDialogCancel
              disabled={isClearingTrash}
              className="cursor-pointer rounded-md h-8 text-xs font-semibold"
            >
              إلغاء
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={isClearingTrash}
              onClick={(e) => {
                e.preventDefault();
                handleConfirmEmptyTrash();
              }}
              className="cursor-pointer rounded-md h-8 text-xs font-semibold bg-destructive-action hover:bg-destructive-action-hover text-destructive-foreground gap-1.5"
            >
              <Trash className="w-4 h-4" />
              <span>{isClearingTrash ? 'جاري الإفراغ ...' : 'إفراغ نهائي'}</span>
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
});
