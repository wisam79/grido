import React, { useEffect, useLayoutEffect, useRef } from 'react';

import { CanvasOverlayHost } from '@/components/editor/canvas/canvas-overlay-host';
import { notifyPanelTransition } from '@/components/editor/canvas/use-stable-viewport-size';
import { cn } from '@/lib/utils';

import { MobilePanelsSheet } from './mobile-panels-sheet';
import { WorkspacePanelRail, CompactToolLauncher } from './workspace-panel-rail';

import type { useWorkspacePanels } from '@/hooks/use-workspace-panels';

interface WorkspaceLayoutProps {
  templatesContent: React.ReactNode;
  propertiesContent: React.ReactNode;
  canvasContent: React.ReactNode;
  footerContent?: React.ReactNode;
  floatingFeedback?: React.ReactNode;
  panelsHook: ReturnType<typeof useWorkspacePanels>;
}

export const WorkspaceLayout = React.memo(function WorkspaceLayout({
  templatesContent,
  propertiesContent,
  canvasContent,
  footerContent,
  floatingFeedback,
  panelsHook,
}: WorkspaceLayoutProps) {
  const {
    breakpoint,
    isTemplatesDrawerOpen,
    isMobileSheetOpen,
    mobileActiveTab,
    isZenMode,
    toggleZenMode,
    setIsMobileSheetOpen,
    setMobileActiveTab,
  } = panelsHook;

  const isCompact = breakpoint === 'compact';

  // Desktop sidebars (>= 1024px): Left tools drawer and Right inspector are independent and docked
  const isLeftDrawerOpen = !isCompact && isTemplatesDrawerOpen;
  const isRightPanelOpen = !isCompact && panelsHook.isInspectorOpen;
  const templatesRef = useRef<HTMLElement>(null);
  const propertiesRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLElement>(null);
  const panelFocusRef = useRef<'templates' | 'properties' | null>(null);
  useLayoutEffect(() => {
    const focusedPanel = panelFocusRef.current;
    const closed =
      focusedPanel === 'templates'
        ? !isLeftDrawerOpen
        : focusedPanel === 'properties'
          ? !isRightPanelOpen
          : false;
    if (!closed) return;
    const active = document.activeElement;
    const panel = focusedPanel === 'templates' ? templatesRef.current : propertiesRef.current;
    // Do not steal focus from a newly opened dialog or an already focused rail button.
    if (active === document.body || (active instanceof Node && panel?.contains(active))) {
      canvasRef.current?.focus({ preventScroll: true });
    }
    panelFocusRef.current = null;
  }, [isLeftDrawerOpen, isRightPanelOpen]);

  // 🧭 تتبع تغير حالة ظهور الألواح الجانبية لبدء حلقة المزامنة النشطة للكانفاس فوراً بـ 60fps
  const isInitialMount = useRef(true);
  useEffect(() => {
    if (isInitialMount.current) {
      isInitialMount.current = false;
      return;
    }
    notifyPanelTransition();
  }, [isRightPanelOpen, isLeftDrawerOpen]);

  // ltr-island موثقة (عقد الاتجاه R37): main ثابت LTR فيزيائياً — Rail
  // يساراً والمفتش يميناً دائماً لاستقرار الكانفس. المحتوى الداخلي لكل
  // لوحة معزول بـ dir="rtl". الفواصل border-e/border-s منطقية لتتبع الاتجاه.
  return (
    <main
      data-testid="workspace-layout"
      dir="ltr"
      className="flex-1 flex flex-col h-full w-full min-w-0 overflow-hidden relative select-none"
    >
      {/* الصف الرئيسي الحاوي للشريط الجانبي والألواح ومنطقة الكانفاس */}
      <div className="flex-1 flex min-h-0 w-full overflow-hidden relative">
        {/* 1. الشريط الأيقوني الجانبي الأيسر (Rail - 48px) يظهر في Standard و Wide */}
        {!isCompact && (
          <WorkspacePanelRail
            activeStudioTab={panelsHook.activeStudioTab}
            activeCollageTab={panelsHook.activeCollageTab}
            isDrawerOpen={isLeftDrawerOpen}
            isZenMode={isZenMode}
            onSelectStudioTab={panelsHook.selectStudioTab}
            onSelectCollageTab={panelsHook.selectCollageTab}
            onToggleZenMode={toggleZenMode}
            isLauncherOpen={panelsHook.isLauncherOpen}
            onLauncherOpenChange={panelsHook.setIsLauncherOpen}
          />
        )}

        {/* 2. درج الأدوات والقوالب الأيسر (Left Drawer - 288px) — يظهر في كل شاشات سطح المكتب */}
        {!isCompact && (
          <aside
            ref={templatesRef}
            onFocusCapture={() => {
              panelFocusRef.current = 'templates';
            }}
            onBlurCapture={(event) => {
              if (
                event.relatedTarget instanceof Node &&
                !event.currentTarget.contains(event.relatedTarget)
              )
                panelFocusRef.current = null;
            }}
            aria-label="لوحة القوالب"
            aria-hidden={!isLeftDrawerOpen}
            inert={!isLeftDrawerOpen}
            data-testid="workspace-panel-templates"
            data-collapsed={!isLeftDrawerOpen}
            className={cn(
              'h-full shrink-0 border-e border-border bg-sidebar z-(--z-panel) overflow-hidden fluent-panel-motion',
              isLeftDrawerOpen
                ? 'w-[288px] min-w-[288px] max-w-[288px]'
                : 'w-0 min-w-0 max-w-0 pointer-events-none',
            )}
          >
            <div
              dir="rtl"
              className={cn(
                'h-full w-[288px] flex flex-col overflow-hidden fluent-panel-content-motion',
                isLeftDrawerOpen ? 'translate-x-0' : '-translate-x-full',
              )}
            >
              {templatesContent}
            </div>
          </aside>
        )}

        {/* 3. منطقة الكانفس الرئيسية (الوسط - مضمونة بأقصى مساحة ممكنة) */}
        <section
          ref={canvasRef}
          tabIndex={-1}
          aria-label="مساحة الرسم"
          data-testid="workspace-canvas-shell"
          data-layout="canvas-center"
          className="flex-1 flex flex-col min-w-0 bg-background relative z-(--z-canvas-overlay) overflow-hidden h-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary"
        >
          {/* حاوية العناصر العائمة داخل الكانفاس: `overflow-hidden` هنا هو ما يمنع
              شريط التحديد السريع من الطفو على الشريط الجانبي/الأدوات */}
          <div className="flex-1 relative w-full min-h-0 overflow-hidden">
            <CanvasOverlayHost>
              {canvasContent}
              {floatingFeedback}
            </CanvasOverlayHost>
            {/* لوحة الأوامر (Command Palette) المركزية على سطح المكتب أو زر الجوال */}
            {(!isCompact || (!isZenMode && isCompact)) && (
              <div
                className={
                  isCompact ? 'absolute bottom-4 start-4 z-(--z-quick-bar) no-print' : 'no-print'
                }
              >
                <CompactToolLauncher
                  activeStudioTab={panelsHook.activeStudioTab}
                  activeCollageTab={panelsHook.activeCollageTab}
                  onSelectStudioTab={panelsHook.selectStudioTab}
                  onSelectCollageTab={panelsHook.selectCollageTab}
                  isLauncherOpen={panelsHook.isLauncherOpen}
                  onLauncherOpenChange={panelsHook.setIsLauncherOpen}
                  isCompact={isCompact}
                />
              </div>
            )}
          </div>
        </section>

        {/* 4. لوحة المفتش والخصائص اليمنى (Right Inspector - 288px) — مثبتة ومستقرة يميناً دائماً */}
        {!isCompact && (
          <aside
            ref={propertiesRef}
            onFocusCapture={() => {
              panelFocusRef.current = 'properties';
            }}
            onBlurCapture={(event) => {
              if (
                event.relatedTarget instanceof Node &&
                !event.currentTarget.contains(event.relatedTarget)
              )
                panelFocusRef.current = null;
            }}
            aria-label="لوحة خصائص العنصر"
            aria-hidden={!isRightPanelOpen}
            inert={!isRightPanelOpen}
            data-testid="workspace-panel-properties"
            data-collapsed={!isRightPanelOpen}
            className={cn(
              'h-full shrink-0 border-s border-border bg-sidebar z-(--z-panel) overflow-hidden fluent-panel-motion',
              isRightPanelOpen
                ? 'w-[288px] min-w-[288px] max-w-[288px]'
                : 'w-0 min-w-0 max-w-0 pointer-events-none',
            )}
          >
            <div dir="rtl" className="h-full w-[288px] flex flex-col overflow-hidden">
              {propertiesContent}
            </div>
          </aside>
        )}
      </div>

      {/* الشريط السفلي المتصل بكامل عرض الواجهة (Full-Width Status Bar) */}
      {footerContent && (
        <footer className="h-8 shrink-0 border-t border-border bg-sidebar px-3 flex items-center justify-between relative z-(--z-panel) no-print select-none">
          {footerContent}
        </footer>
      )}

      {/* 5. ورقة اللوحات للجوال والشاشات المدمجة (< 1024px) */}
      <MobilePanelsSheet
        open={isCompact && isMobileSheetOpen}
        onOpenChange={setIsMobileSheetOpen}
        activeTab={mobileActiveTab}
        onActiveTabChange={setMobileActiveTab}
        templatesContent={templatesContent}
        propertiesContent={propertiesContent}
      />
    </main>
  );
});
