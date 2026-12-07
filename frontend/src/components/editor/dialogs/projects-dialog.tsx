import { useState, useEffect, useRef } from 'react';
import { toast } from 'sonner';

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
import { FluentSegmentedControl } from '@/components/ui/blocks';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
  DialogCloseButton,
} from '@/components/ui/dialog';
import { Spinner } from '@/components/ui/huge-icon';
import {
  FolderOpen,
  FloppyDisk,
  Trash,
  Calendar,
  Database,
  DownloadSimple,
  UploadSimple,
  Warning,
  MagnifyingGlass,
  ArrowsDownUp,
  PushPin,
  PushPinSlash,
} from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { ProjectsSkeleton } from '@/components/ui/skeleton';
import { isPristineWorkspace, persistDetachedDraft } from '@/hooks/use-autosave';
import { useEditorStore } from '@/lib/editor-store';
import { advanceDocumentSession, getDocumentSession } from '@/lib/io/document-session';
import {
  buildProjectDocument,
  serializeEditorState,
  projectFileToDomainProject,
  domainProjectToProjectFile,
} from '@/lib/io/project-serializer';
import { createLogger } from '@/lib/logger';
import { captureHistoryEntry } from '@/lib/store/history-snapshot';
import { FOCUS_RING } from '@/lib/ui/ui-compliance';
import { cn, uid } from '@/lib/utils';
import { toErrorMessage } from '@/lib/wails-error';

import {
  ExportBackupToPath,
  ImportBackupFromPath,
  PickBackupFile,
  ResetLibrary,
} from '../../../../wailsjs/go/handlers/BackupHandler';
import {
  SaveProject,
  GetAllProjects,
  GetProject,
  DeleteProject,
} from '../../../../wailsjs/go/handlers/ProjectHandler';

import type { domain } from '../../../../wailsjs/go/models';

const logger = createLogger('projects-dialog');

type ProjectTab = 'save' | 'list' | 'backup';
type ProjectOperation = 'save' | 'load' | 'delete' | 'export' | 'pick' | 'import' | 'reset';

function captureCanvasIdentity() {
  return { id: useEditorStore.getState().projectId, session: getDocumentSession() };
}

// A committed library operation can invalidate the save target even after the
// dialog closes. Never replace canvas data or its undo/redo history.
function detachRetainedCanvas(identity: ReturnType<typeof captureCanvasIdentity>) {
  const state = useEditorStore.getState();
  if (
    !identity.id ||
    state.projectId !== identity.id ||
    getDocumentSession() !== identity.session
  ) {
    return false;
  }
  advanceDocumentSession();
  useEditorStore.setState({
    projectId: null,
    projectName: null,
    lastSavedEntry: null,
    isDirty: true,
  });
  const detachedSession = getDocumentSession();
  void persistDetachedDraft()
    .then((saved) => {
      if (!saved && getDocumentSession() === detachedSession) {
        toast.error('تعذّر حفظ مسودة مساحة العمل تلقائياً');
      }
    })
    .catch((err: unknown) => logger.error('Failed to persist detached draft:', err));
  return true;
}

interface ProjectsDialogProps {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  trigger?: React.ReactNode;
  defaultTab?: 'save' | 'list';
}

export function ProjectsDialog({
  open,
  onOpenChange,
  trigger,
  defaultTab = 'save',
}: ProjectsDialogProps) {
  const [internalOpen, setInternalOpen] = useState(false);
  const isControlled = open !== undefined;
  const isOpen = isControlled ? open : internalOpen;
  const setIsOpen = isControlled ? onOpenChange : setInternalOpen;
  const activeProjectId = useEditorStore((s) => s.projectId);

  const [activeTab, setActiveTab] = useState<ProjectTab>(defaultTab);
  const [projectName, setProjectName] = useState('');
  const [projectsList, setProjectsList] = useState<domain.Project[]>([]);
  const [isFetchingProjects, setIsFetchingProjects] = useState(false);
  const [projectsError, setProjectsError] = useState<string | null>(null);
  const [operation, setOperation] = useState<ProjectOperation | null>(null);
  const inFlightRef = useRef<ProjectOperation | null>(null);
  const isMountedRef = useRef(true);
  const isOpenRef = useRef(false);
  const dialogSessionRef = useRef(0);
  const tabGenRef = useRef(0);
  const fetchGenRef = useRef(0);
  const isCurrentDialog = (session: number) =>
    isMountedRef.current && isOpenRef.current && session === dialogSessionRef.current;
  const handleOpenChange = (next: boolean) => {
    if (!next) {
      isOpenRef.current = false;
      dialogSessionRef.current += 1;
    }
    setIsOpen?.(next);
  };
  const [deleteId, setDeleteId] = useState<string | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      dialogSessionRef.current += 1;
    };
  }, []);

  // Synchronous guard: Enter, clicks, tab switches, or closing/reopening the
  // dialog must not allow a second library operation while one is outstanding.
  const beginOperation = (kind: ProjectOperation) => {
    if (inFlightRef.current || !isOpenRef.current) return null;
    const session = dialogSessionRef.current;
    const tab = tabGenRef.current;
    inFlightRef.current = kind;
    setOperation(kind);
    return {
      currentDialog: () => isCurrentDialog(session),
      currentTab: () => isCurrentDialog(session) && tab === tabGenRef.current,
      finish: () => {
        inFlightRef.current = null;
        if (isMountedRef.current) setOperation(null);
      },
    };
  };

  const [importPath, setImportPath] = useState<string | null>(null);
  const [importMode, setImportMode] = useState<'merge' | 'overwrite'>('merge');
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);

  // Search & Sort & Pin states
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'date_desc' | 'date_asc' | 'name_asc'>('date_desc');
  // مشروع بانتظار تأكيد الاستبدال — يُحفظ هنا قبل تحميله فوق عمل غير محفوظ
  const [pendingLoadProject, setPendingLoadProject] = useState<domain.Project | null>(null);
  const [pinnedProjects, setPinnedProjects] = useState<string[]>(() => {
    try {
      const savedPinned = localStorage.getItem('grido_pinned_projects');
      if (savedPinned) {
        const parsed: unknown = JSON.parse(savedPinned);
        if (Array.isArray(parsed)) {
          return parsed.filter((id): id is string => typeof id === 'string');
        }
      }
    } catch {
      /* ignore */
    }
    return [];
  });

  const togglePin = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    setPinnedProjects((prev) => {
      const newPinned = prev.includes(id) ? prev.filter((p) => p !== id) : [...prev, id];
      try {
        localStorage.setItem('grido_pinned_projects', JSON.stringify(newPinned));
      } catch {
        /* ignore */
      }
      return newPinned;
    });
  };

  // تحميل قائمة المشاريع عند فتح نافذة الحوار أو الانتقال لتبويب القائمة
  const fetchProjects = async () => {
    const fetchGen = ++fetchGenRef.current;
    const fetchDialogSession = dialogSessionRef.current;
    setIsFetchingProjects(true);
    setProjectsError(null);
    try {
      const list = await GetAllProjects();
      if (
        !isMountedRef.current ||
        fetchGen !== fetchGenRef.current ||
        dialogSessionRef.current !== fetchDialogSession
      ) {
        return;
      }
      setProjectsList(list || []);
    } catch (err) {
      if (
        !isMountedRef.current ||
        fetchGen !== fetchGenRef.current ||
        dialogSessionRef.current !== fetchDialogSession
      ) {
        return;
      }
      logger.error('Failed to load projects:', err);
      const message = toErrorMessage(err, 'فشل تحميل المشاريع');
      setProjectsError(message);
      toast.error(message);
    } finally {
      if (
        isMountedRef.current &&
        fetchGen === fetchGenRef.current &&
        dialogSessionRef.current === fetchDialogSession
      ) {
        setIsFetchingProjects(false);
      }
    }
  };

  useEffect(() => {
    isOpenRef.current = Boolean(isOpen);
    dialogSessionRef.current += 1;
    fetchGenRef.current += 1;
    tabGenRef.current += 1;
    if (isOpen) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setActiveTab(defaultTab);
      setIsFetchingProjects(true);
      setProjectsError(null);
      const session = dialogSessionRef.current;
      Promise.resolve().then(() => {
        if (isCurrentDialog(session)) void fetchProjects();
      });
    } else {
      setIsFetchingProjects(false);
      setDeleteId(null);
      setPendingLoadProject(null);
      setImportPath(null);
      setResetConfirmOpen(false);
      setSearchQuery('');
    }
  }, [isOpen, defaultTab]);

  const refreshOpenLibrary = () => {
    if (isMountedRef.current && isOpenRef.current) void fetchProjects();
  };

  const handleSave = async () => {
    if (inFlightRef.current) return;
    const trimmedName = projectName.trim();
    if (!trimmedName) {
      toast.error('أدخل اسم المشروع');
      return;
    }
    const attempt = beginOperation('save');
    if (!attempt) return;

    const state = useEditorStore.getState();
    const projectIdBefore = state.projectId;
    const documentSession = getDocumentSession();
    try {
      const submittedHistory = captureHistoryEntry(state);
      const currentId = state.projectId || uid();
      const projectFile = serializeEditorState(state);
      // بصمة لقطة الإرسال تُحسب مرة واحدة من اللقطة الجاهزة (بدون savedAt
      // الزمني) — تُعاد استخدامها في المقارنة اللاحقة بدل تسلسلَين إضافيين
      // كاملين عند اكتمال الحفظ (كانت لقطة الإرسال تُسلسل من جديد هناك).
      const sentFingerprint = JSON.stringify({ ...projectFile, savedAt: undefined });
      const projectData = projectFileToDomainProject(projectFile, currentId, trimmedName);

      await SaveProject(projectData);
      const live = useEditorStore.getState();
      // إخلاء أقدم لقطة ليس تبديل مستند؛ الجلسة تتغير عند reset/load فقط.
      if (live.projectId === projectIdBefore && getDocumentSession() === documentSession) {
        // المقارنة تعيد استخدام بصمة لقطة الإرسال المحسوبة أعلاه — الحيّ يُسلسل
        // مرة واحدة فقط عبر بنية المستند الثابتة (بدون savedAt)، فلا إعادة
        // تسلسل كاملة ولا تسلسل ثانٍ للقطة المرسلة. (ترتيب المفاتيح متطابق:
        // JSON.stringify يُسقط savedAt: undefined من بصمة الإرسال.)
        const unchanged = JSON.stringify(buildProjectDocument(live)) === sentFingerprint;
        useEditorStore.setState({
          projectId: currentId,
          projectName: trimmedName,
          isDirty: !unchanged,
          // مرساة الحفظ هي لقطة الإرسال، حتى مع وجود تعديلات حيّة أحدث منها.
          lastSavedEntry: submittedHistory,
        });
      }
      refreshOpenLibrary();
      if (!attempt.currentDialog()) return;
      toast.success(
        projectIdBefore
          ? 'تم تحديث المشروع بنجاح'
          : 'تم حفظ المشروع بنجاح في قاعدة البيانات المحلية',
      );
      if (attempt.currentTab() && getDocumentSession() === documentSession) {
        setProjectName('');
        setActiveTab('list');
      }
    } catch (err) {
      if (attempt.currentDialog()) {
        logger.error('Failed to save project:', err);
        toast.error(toErrorMessage(err, 'فشل حفظ المشروع'));
      }
    } finally {
      attempt.finish();
    }
  };

  const performLoad = async (project: domain.Project) => {
    const attempt = beginOperation('load');
    if (!attempt) return;
    const loadDocSession = getDocumentSession();
    const isCurrent = () => attempt.currentTab() && getDocumentSession() === loadDocSession;
    try {
      const fullProject = await GetProject(project.id);
      if (!isCurrent()) return;
      if (!fullProject) throw new Error('تعذّر العثور على المشروع في المكتبة');
      const projectData = domainProjectToProjectFile(fullProject);
      useEditorStore.getState().loadProject(projectData, fullProject.id, fullProject.name);
      toast.success(`تم تحميل المشروع: ${fullProject.name}`);
      setProjectName(fullProject.name);
      handleOpenChange(false);
    } catch (err) {
      if (!isCurrent()) return;
      logger.error('Failed to load project details:', err);
      toast.error(toErrorMessage(err, 'فشل تحميل المشروع'));
    } finally {
      attempt.finish();
    }
  };

  // 🛡️ تحميل مشروع فوق عمل غير محفوظ كان يطمسه بلا أي تحذير (نفس حارس
  // المسودة القديمة في use-autosave): مساحة عمل نقية (لا عناصر، لا صور
  // خانات، لا مشروع محمّل، لا خطوة تراجع) = لا شيء يُفقد فيُحمَّل مباشرة،
  // وغير ذلك يمر بتأكيد صريح أولاً.
  const handleLoad = (project: domain.Project) => {
    if (inFlightRef.current) return;
    if (isPristineWorkspace()) {
      void performLoad(project);
      return;
    }
    setPendingLoadProject(project);
  };

  const handleDelete = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setDeleteId(id);
  };

  const confirmDelete = async () => {
    if (!deleteId) return;
    const attempt = beginOperation('delete');
    if (!attempt) return;
    const canvas = captureCanvasIdentity();
    setDeleteId(null);
    try {
      await DeleteProject(deleteId);
      const detached = canvas.id === deleteId && detachRetainedCanvas(canvas);
      refreshOpenLibrary();
      if (!attempt.currentDialog()) return;
      if (detached) setProjectName('');
      toast.success('تم حذف المشروع');
    } catch (err) {
      if (!attempt.currentDialog()) return;
      logger.error('Failed to delete project:', err);
      toast.error(toErrorMessage(err, 'فشل حذف المشروع'));
    } finally {
      attempt.finish();
    }
  };

  const handleExportBackup = async () => {
    const attempt = beginOperation('export');
    if (!attempt) return;
    try {
      const savedPath = await ExportBackupToPath('grido_backup.grido-backup');
      if (!attempt.currentDialog()) return;
      if (!savedPath) {
        toast.info('تم إلغاء التصدير');
        return;
      }
      toast.success('تم تصدير النسخة الاحتياطية');
    } catch (err) {
      if (!attempt.currentDialog()) return;
      logger.error('Failed to export backup:', err);
      toast.error(toErrorMessage(err, 'فشل تصدير النسخة الاحتياطية'));
    } finally {
      attempt.finish();
    }
  };

  const handlePickBackup = async () => {
    const attempt = beginOperation('pick');
    if (!attempt) return;
    try {
      const path = await PickBackupFile();
      if (!path || !attempt.currentTab()) return;
      setImportMode('merge');
      setImportPath(path);
    } catch (err) {
      if (!attempt.currentTab()) return;
      logger.error('Failed to select backup:', err);
      toast.error(toErrorMessage(err, 'تعذّر اختيار ملف النسخة الاحتياطية'));
    } finally {
      attempt.finish();
    }
  };

  const handleConfirmImport = async () => {
    if (!importPath) return;
    const attempt = beginOperation('import');
    if (!attempt) return;
    const canvas = captureCanvasIdentity();
    setImportPath(null);
    try {
      const result = await ImportBackupFromPath(importPath, importMode, canvas.id ?? '');
      const detached = result.currentProjectAffected && detachRetainedCanvas(canvas);
      if (result.changed) refreshOpenLibrary();
      if (!attempt.currentDialog()) return;
      if (detached) setProjectName('');
      if (result.changed) {
        toast.success('تم استيراد المشاريع');
      } else {
        toast.info('لم تتغير مكتبة المشاريع');
      }
    } catch (err) {
      if (!attempt.currentDialog()) return;
      logger.error('Failed to import backup:', err);
      toast.error(toErrorMessage(err, 'فشل استيراد المشاريع'));
    } finally {
      attempt.finish();
    }
  };

  const handleConfirmReset = async () => {
    const attempt = beginOperation('reset');
    if (!attempt) return;
    const canvas = captureCanvasIdentity();
    setResetConfirmOpen(false);
    try {
      await ResetLibrary();
      const detached = detachRetainedCanvas(canvas);
      refreshOpenLibrary();
      if (!attempt.currentDialog()) return;
      if (detached) setProjectName('');
      toast.success('تم تفريغ مكتبة المشاريع');
    } catch (err) {
      if (!attempt.currentDialog()) return;
      logger.error('Failed to reset library:', err);
      toast.error(toErrorMessage(err, 'فشل تهيئة مكتبة المشاريع'));
    } finally {
      attempt.finish();
    }
  };

  const filteredProjects = projectsList
    .filter((p) => p.name.toLowerCase().includes(searchQuery.toLowerCase()))
    .sort((a, b) => {
      // Pinned projects always at the top
      const aPinned = pinnedProjects.includes(a.id);
      const bPinned = pinnedProjects.includes(b.id);
      if (aPinned && !bPinned) return -1;
      if (!aPinned && bPinned) return 1;

      // Sort logic
      if (sortBy === 'date_desc') {
        return new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime();
      } else if (sortBy === 'date_asc') {
        return new Date(a.updatedAt).getTime() - new Date(b.updatedAt).getTime();
      } else if (sortBy === 'name_asc') {
        return a.name.localeCompare(b.name, 'ar-SA');
      }
      return 0;
    });

  return (
    <>
      <Dialog open={isOpen} onOpenChange={handleOpenChange}>
        {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
        <DialogContent
          showCloseButton={false}
          aria-describedby={undefined}
          className="sm:max-w-[520px] max-h-[88vh] flex flex-col overflow-hidden bg-card border border-border/80 dark:border-white/10 shadow-fluent-16 rounded-xl p-5 sm:p-6 font-cairo fluent-specular"
          dir="rtl"
        >
          <DialogHeader className="border-b border-border/40 pb-3 shrink-0">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <DialogTitle className="text-foreground font-cairo text-base font-bold">
                  مكتبة المشاريع
                </DialogTitle>
              </div>
              <DialogCloseButton />
            </div>
          </DialogHeader>

          {/* 🛡️ H11 من تدقيق 2026-10-08: كان الرأس Radix `Tabs` بينما المبدّل
              `FluentSegmentedControl` يُخرج role="tab" خاصاً به — فـ `aria-controls`
              غير موجود على الأزرار و`aria-labelledby` على اللوح يشير لمعرّف غير
              موجود. صار الرأس tablist حقيقياً وكل لوح `role="tabpanel"` مربوط. */}
          <div className="w-full mt-4 font-cairo flex-1 min-h-0 flex flex-col">
            <FluentSegmentedControl<ProjectTab>
              layoutId="projects-dialog-tabs"
              idPrefix="projects-tabs"
              value={activeTab}
              onChange={(nextTab) => {
                if (nextTab === activeTab) return;
                tabGenRef.current += 1;
                setActiveTab(nextTab);
                if (nextTab === 'list') {
                  fetchProjects();
                }
              }}
              size="md"
              className="mb-4"
              options={[
                {
                  id: 'save',
                  label: 'حفظ',
                  icon: <FloppyDisk className="w-3.5 h-3.5 shrink-0" />,
                  tooltip: 'حفظ المشروع الحالي',
                },
                {
                  id: 'list',
                  label: 'المشاريع',
                  icon: <FolderOpen className="w-3.5 h-3.5 shrink-0" />,
                  tooltip: 'المشاريع المحفوظة',
                },
                {
                  id: 'backup',
                  label: 'النسخ',
                  icon: <Database className="w-3.5 h-3.5 shrink-0" />,
                  tooltip: 'النسخ الاحتياطي',
                },
              ]}
            />

            {activeTab === 'save' && (
              <div
                role="tabpanel"
                id="projects-tabs-content-save"
                aria-labelledby="projects-tabs-trigger-save"
                className="space-y-4 py-2 min-h-[260px]"
              >
                <div className="space-y-2">
                  <Label htmlFor="proj-name" className="text-xs font-semibold">
                    اسم المشروع
                  </Label>
                  <Input
                    id="proj-name"
                    placeholder="اسم المشروع..."
                    className="h-8 text-xs rounded-md"
                    value={projectName}
                    onChange={(e) => setProjectName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && handleSave()}
                    disabled={operation !== null}
                  />
                </div>
                <Button
                  className="w-full h-8 gap-2 mt-2 rounded-md font-semibold text-xs shadow-xs"
                  onClick={handleSave}
                  disabled={operation !== null}
                >
                  {operation === 'save' ? (
                    <>
                      <Spinner className="w-3.5 h-3.5" size={14} />
                      <span>جاري الحفظ ...</span>
                    </>
                  ) : (
                    <>
                      <FloppyDisk className="w-3.5 h-3.5 shrink-0" weight="bold" />
                      <span>حفظ المشروع</span>
                    </>
                  )}
                </Button>
              </div>
            )}

            {activeTab === 'list' && (
              <div
                role="tabpanel"
                id="projects-tabs-content-list"
                aria-labelledby="projects-tabs-trigger-list"
                className="space-y-3 py-1 min-h-[260px]"
              >
                {/* شريط البحث والفرز */}
                <div className="flex gap-2 items-center">
                  <div className="relative flex-1">
                    <MagnifyingGlass className="absolute start-2.5 top-2 text-muted-foreground w-4 h-4 shrink-0" />
                    <Input
                      aria-label="بحث في المشاريع"
                      placeholder="بحث في المشاريع..."
                      className="ps-8 h-8 text-xs rounded-md"
                      value={searchQuery}
                      onChange={(e) => setSearchQuery(e.target.value)}
                    />
                  </div>
                  <div className="flex bg-muted/30 rounded-md border border-border/40 p-0.5 h-8 items-center">
                    <button
                      type="button"
                      onClick={() => setSortBy(sortBy === 'date_desc' ? 'date_asc' : 'date_desc')}
                      aria-label="ترتيب بالتاريخ"
                      aria-pressed={sortBy.startsWith('date')}
                      className={cn(
                        'h-7 px-2.5 flex items-center justify-center rounded-md text-xs transition-colors cursor-pointer',
                        FOCUS_RING,
                        sortBy.startsWith('date')
                          ? 'bg-background shadow-2xs text-primary font-bold'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                      title="ترتيب بالتاريخ"
                    >
                      <Calendar
                        className="w-3.5 h-3.5 shrink-0"
                        weight={sortBy.startsWith('date') ? 'bold' : 'regular'}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={() => setSortBy('name_asc')}
                      aria-label="ترتيب أبجدي"
                      aria-pressed={sortBy.startsWith('name')}
                      className={cn(
                        'h-7 px-2.5 flex items-center justify-center rounded-md text-xs transition-colors cursor-pointer',
                        FOCUS_RING,
                        sortBy.startsWith('name')
                          ? 'bg-background shadow-2xs text-primary font-bold'
                          : 'text-muted-foreground hover:text-foreground',
                      )}
                      title="ترتيب أبجدي"
                    >
                      <ArrowsDownUp
                        className="w-3.5 h-3.5 shrink-0"
                        weight={sortBy.startsWith('name') ? 'bold' : 'regular'}
                      />
                    </button>
                  </div>
                </div>

                {isFetchingProjects ? (
                  <div role="status" aria-label="جاري تحميل المشاريع" aria-busy="true">
                    <ProjectsSkeleton rows={4} />
                    <span className="sr-only">جاري تحميل المشاريع</span>
                  </div>
                ) : projectsError ? (
                  <div role="alert" className="py-6 space-y-3 text-center text-xs">
                    <p className="text-destructive">تعذر تحميل المشاريع: {projectsError}</p>
                    <Button
                      variant="outline"
                      className="coarse-touch-target"
                      onClick={() => void fetchProjects()}
                    >
                      إعادة المحاولة
                    </Button>
                  </div>
                ) : projectsList.length === 0 ? (
                  <div
                    role="status"
                    className="text-center py-10 border-2 border-dashed rounded-md text-muted-foreground text-xs"
                  >
                    لا توجد مشاريع محفوظة
                  </div>
                ) : filteredProjects.length === 0 ? (
                  <div
                    role="status"
                    className="text-center py-10 border border-dashed rounded-md text-muted-foreground text-xs space-y-3"
                  >
                    <p>لا توجد نتائج</p>
                    <Button
                      variant="outline"
                      className="coarse-touch-target"
                      onClick={() => setSearchQuery('')}
                    >
                      مسح البحث
                    </Button>
                  </div>
                ) : (
                  <div className="max-h-[320px] overflow-y-auto space-y-2 pr-1 custom-scrollbar">
                    {filteredProjects.map((project) => {
                      const isPinned = pinnedProjects.includes(project.id);
                      return (
                        <div
                          key={project.id}
                          className="flex items-center justify-between rounded-md border border-border/60 bg-muted/20 hover:bg-accent/40 transition-colors duration-150 group relative overflow-hidden fluent-specular"
                        >
                          {isPinned && (
                            <div className="absolute top-0 right-0 w-1.5 h-full bg-primary/80" />
                          )}
                          <button
                            type="button"
                            onClick={() => handleLoad(project)}
                            disabled={operation !== null}
                            className="min-w-0 flex-1 p-2.5 text-start cursor-pointer rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
                            aria-label={`فتح المشروع ${project.name}`}
                          >
                            <div className="space-y-1 pl-2 pr-1">
                              <h4 className="font-semibold text-xs text-foreground/90 group-hover:text-primary transition-colors flex items-center gap-1.5">
                                {isPinned && (
                                  <PushPin
                                    className="text-primary w-3 h-3 shrink-0"
                                    weight="fill"
                                  />
                                )}
                                <span className="truncate">{project.name}</span>
                                {activeProjectId === project.id && (
                                  <span className="bg-muted text-muted-foreground border border-border/60 px-1.5 py-0.5 rounded-md text-micro font-medium shrink-0">
                                    الحالي
                                  </span>
                                )}
                              </h4>
                              <div className="flex items-center gap-3 text-micro text-muted-foreground">
                                <span className="bg-primary/10 text-primary px-1.5 py-0.5 rounded-md font-semibold">
                                  {project.mode === 'single' ? 'تعديل حر' : 'كولاج'}
                                </span>
                                <span className="flex items-center gap-1">
                                  <Calendar className="w-3 h-3 shrink-0" />
                                  {project.updatedAt
                                    ? new Date(project.updatedAt).toLocaleDateString(
                                        'ar-EG-u-nu-latn',
                                      )
                                    : ''}
                                </span>
                              </div>
                            </div>
                          </button>

                          <div className="flex items-center px-2 opacity-100 md:opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity gap-1">
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={(e) => togglePin(e, project.id)}
                              className="h-8 w-8 p-0 rounded-md text-muted-foreground hover:text-primary hover:bg-primary/10"
                              title={isPinned ? 'إلغاء التثبيت' : 'تثبيت في الأعلى'}
                              aria-label={isPinned ? 'إلغاء التثبيت' : 'تثبيت في الأعلى'}
                            >
                              {isPinned ? (
                                <PushPinSlash className="w-3.5 h-3.5 shrink-0" />
                              ) : (
                                <PushPin className="w-3.5 h-3.5 shrink-0" />
                              )}
                            </Button>
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={(e) => handleDelete(project.id, e)}
                              disabled={operation !== null}
                              className="h-8 w-8 p-0 rounded-md text-muted-foreground hover:text-destructive hover:bg-destructive/10"
                              aria-label="حذف"
                            >
                              <Trash className="w-3.5 h-3.5 shrink-0" />
                            </Button>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {activeTab === 'backup' && (
              <div
                role="tabpanel"
                id="projects-tabs-content-backup"
                aria-labelledby="projects-tabs-trigger-backup"
                className="space-y-4 py-2 min-h-[260px]"
              >
                <div className="space-y-3">
                  {operation && (
                    <p
                      role="status"
                      className="flex items-center gap-2 text-xs text-muted-foreground"
                    >
                      <Spinner className="h-3.5 w-3.5" size={14} />
                      {operation === 'export'
                        ? 'جاري التصدير ...'
                        : operation === 'pick'
                          ? 'جاري اختيار الملف ...'
                          : operation === 'import'
                            ? 'جاري الاستيراد ...'
                            : operation === 'reset'
                              ? 'جاري تهيئة المكتبة ...'
                              : 'هناك عملية قيد التنفيذ ...'}
                    </p>
                  )}
                  <div className="p-3 border border-border/60 rounded-md bg-card shadow-xs flex items-center justify-between fluent-specular">
                    <div>
                      <h4 className="text-xs font-bold text-foreground/90">تصدير نسخة احتياطية</h4>
                      <p className="text-xs text-muted-foreground">
                        حفظ المشاريع وصورها المحلية في أرشيف واحد
                      </p>
                    </div>
                    <Button
                      size="sm"
                      onClick={handleExportBackup}
                      disabled={operation !== null}
                      className="gap-1.5 h-8 px-3 rounded-md text-xs font-semibold shadow-xs"
                    >
                      <DownloadSimple
                        className="w-3.5 h-3.5 shrink-0"
                        weight="bold"
                        aria-hidden="true"
                      />
                      <span>تصدير النسخة</span>
                    </Button>
                  </div>

                  <div className="p-3 border border-border/60 rounded-md bg-card shadow-xs flex items-center justify-between fluent-specular">
                    <div>
                      <h4 className="text-xs font-bold text-foreground/90">
                        استيراد نسخة احتياطية
                      </h4>
                      <p className="text-xs text-muted-foreground">
                        استعادة أرشيف Grido أو نسخة JSON قديمة
                      </p>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={handlePickBackup}
                      disabled={operation !== null}
                      className="gap-1.5 h-8 px-3 rounded-md text-xs font-semibold shadow-xs"
                    >
                      <UploadSimple
                        className="w-3.5 h-3.5 shrink-0"
                        weight="bold"
                        aria-hidden="true"
                      />
                      <span>اختيار ملف</span>
                    </Button>
                  </div>

                  <div className="p-3 border rounded-md bg-destructive/5 border-destructive/20 flex items-center justify-between">
                    <div>
                      <h4 className="text-xs font-bold text-destructive">تهيئة مكتبة المشاريع</h4>
                      <p className="text-xs text-muted-foreground">حذف جميع المشاريع نهائياً</p>
                    </div>
                    <Button
                      variant="destructive"
                      size="sm"
                      onClick={() => {
                        if (!inFlightRef.current) setResetConfirmOpen(true);
                      }}
                      disabled={operation !== null}
                      className="gap-1.5 h-8 px-3 rounded-md text-xs font-semibold shadow-xs"
                    >
                      <Trash className="w-3.5 h-3.5 shrink-0" weight="bold" />
                      <span>حذف الكل</span>
                    </Button>
                  </div>
                </div>
              </div>
            )}
          </div>
        </DialogContent>

        <AlertDialog open={!!deleteId} onOpenChange={(open) => !open && setDeleteId(null)}>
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
                onClick={confirmDelete}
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
          onOpenChange={(open) => !open && setPendingLoadProject(null)}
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
                  const target = pendingLoadProject;
                  setPendingLoadProject(null);
                  if (target) void performLoad(target);
                }}
                className="bg-destructive-action hover:bg-destructive-action-hover text-destructive-foreground font-cairo h-8 px-4 text-xs font-semibold rounded-md shadow-xs"
              >
                تحميل واستبدال
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      </Dialog>

      {/* تأكيد الاستيراد وخيارات الدمج/الاستبدال */}
      <Dialog open={importPath !== null} onOpenChange={(next) => !next && setImportPath(null)}>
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
              onValueChange={(val: string) => setImportMode(val as 'merge' | 'overwrite')}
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
                onClick={() => setImportPath(null)}
                className="h-8 px-4 text-xs font-semibold rounded-md"
              >
                إلغاء
              </Button>
              <Button
                onClick={handleConfirmImport}
                disabled={operation !== null}
                className="h-8 px-4 text-xs font-semibold rounded-md shadow-xs bg-primary-action hover:bg-primary-action-hover text-primary-foreground"
              >
                استيراد
              </Button>
            </DialogFooter>
          </div>
        </DialogContent>
      </Dialog>

      {/* تأكيد التهيئة ومسح قاعدة البيانات */}
      <AlertDialog open={resetConfirmOpen} onOpenChange={setResetConfirmOpen}>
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
              onClick={handleConfirmReset}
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
