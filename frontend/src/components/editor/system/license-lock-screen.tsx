import { useState } from 'react';
import { toast } from 'sonner';

import { GridoBrandMark } from '@/components/editor/system/grido-brand-mark';
import { WindowControls } from '@/components/editor/system/window-controls';
import { WindowResizeHandles } from '@/components/editor/system/window-resize-handles';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/huge-icon';
import { LockSimple, Key, Moon, Sun } from '@/components/ui/icons';
import { Input } from '@/components/ui/input';
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip';
import { FOCUS_RING } from '@/lib/ui/ui-compliance';
import { cn } from '@/lib/utils';
// مسارات مباشرة بدل البرميل: كان هذا الملف (المُحمَّل مع App) يسحب كل الحوارات
// واللوحات إلى الحزمة الرئيسية عبر @/components/editor.

/**
 * LicenseLockScreen — شاشة الترحيب للمستخدم الجديد وشاشة انتهاء التجربة لمن انتهت مدته.
 */
interface LicenseLockScreenProps {
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  isMaximized: boolean;
  isFocused: boolean;
  onMinimize: () => void;
  onMaximize: () => void;
  onClose: () => void;
  onActivate: (key: string) => Promise<unknown>;
  onOpenAccount: () => void;
  onLogout: () => void;
  user: {
    token?: string;
    status?: string;
    plan?: string;
    email?: string;
    name?: string;
  } | null;
}

export function LicenseLockScreen({
  theme,
  onToggleTheme,
  isMaximized,
  isFocused,
  onMinimize,
  onMaximize,
  onClose,
  onActivate,
  onOpenAccount,
  onLogout,
  user,
}: LicenseLockScreenProps) {
  const [lockKey, setLockKey] = useState('');
  const [lockLoading, setLockLoading] = useState(false);

  // تمييز المستخدم الذي انتهت تجربته/خطته عن الزائر الجديد الذي لم يسجل الدخول بعد:
  // حالة 'none' بلا توكن أو غياب المستخدم تعني مستخدماً جديداً يرى شاشة الترحيب بالتجربة المجانية.
  const isExpiredUser = Boolean(
    user &&
    (user.status === 'expired' ||
      (user.token && user.plan === 'free' && user.status !== 'pending')),
  );

  return (
    <div
      className="h-screen flex flex-col overflow-hidden font-cairo bg-background select-none"
      dir="rtl"
    >
      {!isMaximized && <WindowResizeHandles />}
      {/* الرأس الموحد للنافذة */}
      <header
        className={`border-b bg-card/85 backdrop-blur-xl no-print title-bar-draggable select-none transition-opacity duration-200 fluent-specular ${
          !isFocused ? 'opacity-75' : ''
        }`}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('.title-bar-controls, button, a, input, select')) {
            return;
          }
          onMaximize();
        }}
      >
        <div className="flex items-center justify-between ps-4 pe-0 h-9 relative">
          <div className="flex items-center gap-2">
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                isExpiredUser ? 'bg-destructive animate-pulse' : 'bg-primary'
              }`}
            />
            <span className="text-xs font-bold text-foreground/80">
              {isExpiredUser ? 'Grido Studio | انتهت التجربة' : 'Grido Studio'}
            </span>
          </div>

          <div
            className="flex items-center gap-2 h-full title-bar-controls"
            onDoubleClick={(e) => e.stopPropagation()}
          >
            <Tooltip>
              <TooltipTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={onToggleTheme}
                  aria-label={
                    theme === 'light' ? 'التبديل إلى الوضع الداكن' : 'التبديل إلى الوضع المضيء'
                  }
                  className="gap-1.5 h-7 w-7 p-0 flex items-center justify-center text-muted-foreground hover:bg-muted"
                >
                  {theme === 'light' ? (
                    <Moon className="w-3.5 h-3.5" />
                  ) : (
                    <Sun className="w-3.5 h-3.5" />
                  )}
                </Button>
              </TooltipTrigger>
              <TooltipContent
                side="bottom"
                className="font-cairo text-xs font-semibold py-1 px-2.5"
              >
                {theme === 'light' ? 'الوضع الداكن' : 'الوضع المضيء'}
              </TooltipContent>
            </Tooltip>

            <div className="w-px h-5 bg-border mx-1" />

            <WindowControls
              isMaximized={isMaximized}
              onMinimize={onMinimize}
              onMaximize={onMaximize}
              onClose={onClose}
            />
          </div>
        </div>
      </header>

      {/* شاشة الترحيب للمستخدم الجديد أو انتهاء التجربة لمن انتهت مدته */}
      <div className="flex-1 overflow-y-auto flex items-center justify-center bg-background/95 backdrop-blur-2xl text-start p-6">
        <div className="w-full max-w-md bg-card border border-border/80 dark:border-white/10 p-8 rounded-xl shadow-fluent-16 space-y-6 text-center fluent-specular">
          {isExpiredUser ? (
            <>
              <div className="inline-flex p-4 bg-destructive/10 text-destructive rounded-full border border-destructive/20">
                <LockSimple className="w-10 h-10" weight="duotone" />
              </div>

              <div className="space-y-2">
                <h1 className="text-xl font-extrabold text-foreground">انتهت الفترة التجريبية</h1>
                <p className="text-xs text-muted-foreground leading-relaxed">
                  انتهت فترة التجربة المجانية{user?.email ? ` (${user.email})` : ''}. أدخل مفتاح
                  التفعيل للمتابعة.
                </p>
              </div>

              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!lockKey) return;
                  setLockLoading(true);
                  try {
                    await onActivate(lockKey);
                    toast.success('تم تفعيل الترخيص بنجاح!');
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : 'فشل تفعيل الترخيص');
                  } finally {
                    setLockLoading(false);
                  }
                }}
                className="space-y-4 text-start"
              >
                <div className="space-y-1.5">
                  <div className="flex justify-between items-center">
                    <label
                      htmlFor="license-key-input"
                      className="text-xs font-semibold text-foreground"
                    >
                      مفتاح الترخيص
                    </label>
                    <button
                      type="button"
                      onClick={async () => {
                        try {
                          const text = await navigator.clipboard.readText();
                          if (text) {
                            setLockKey(text.trim().toUpperCase());
                            toast.success('تم لصق المفتاح');
                          }
                        } catch {
                          toast.error('الصق المفتاح يدوياً');
                        }
                      }}
                      className={cn(
                        'text-micro text-primary hover:underline font-medium cursor-pointer rounded-sm',
                        FOCUS_RING,
                      )}
                    >
                      لصق من الحافظة
                    </button>
                  </div>
                  <div className="relative" dir="ltr">
                    <Key
                      aria-hidden="true"
                      className="absolute start-3 top-1/2 -translate-y-1/2 text-muted-foreground w-4 h-4 pointer-events-none"
                    />
                    <Input
                      id="license-key-input"
                      type="text"
                      dir="ltr"
                      required
                      placeholder="GRIDO-PRO-XXXX-XXXX-XXXX"
                      value={lockKey}
                      onChange={(e) => setLockKey(e.target.value.toUpperCase())}
                      className="w-full ps-9 pe-4 h-8 text-xs font-mono uppercase rounded-md"
                    />
                  </div>
                </div>

                <Button
                  type="submit"
                  className="w-full h-8 bg-primary-action hover:bg-primary-action-hover text-primary-foreground font-bold text-xs cursor-pointer shadow-xs gap-1.5 rounded-md"
                  disabled={lockLoading}
                >
                  {lockLoading ? (
                    <>
                      <Spinner className="w-3.5 h-3.5" size={14} />
                      <span>جاري التفعيل ...</span>
                    </>
                  ) : (
                    'تفعيل الترخيص'
                  )}
                </Button>
              </form>

              <div className="border-t border-border/40 pt-4 flex flex-col gap-2">
                <Button
                  variant="outline"
                  className="w-full text-xs font-semibold h-8 rounded-md cursor-pointer"
                  onClick={onOpenAccount}
                >
                  إدارة الحساب
                </Button>

                {user && user.token && (
                  <Button
                    variant="ghost"
                    className="w-full text-xs text-destructive hover:bg-destructive/10 h-8 rounded-md cursor-pointer"
                    onClick={onLogout}
                  >
                    تسجيل الخروج
                  </Button>
                )}
              </div>
            </>
          ) : (
            <>
              <GridoBrandMark size={52} className="mx-auto" />

              <div className="space-y-1.5">
                <h1 className="text-xl font-extrabold text-foreground">
                  مرحباً بك في Grido Studio
                </h1>
                <p className="text-xs text-muted-foreground">
                  سجّل دخولك لبدء تجربة مجانية لمدة 7 أيام.
                </p>
              </div>

              <div className="space-y-2.5 pt-1">
                <Button
                  type="button"
                  className="w-full h-9 bg-primary-action hover:bg-primary-action-hover text-primary-foreground font-bold text-xs cursor-pointer shadow-xs rounded-md"
                  onClick={onOpenAccount}
                >
                  تسجيل الدخول / إنشاء حساب
                </Button>

                {user && user.token && (
                  <Button
                    variant="ghost"
                    className="w-full text-xs text-destructive hover:bg-destructive/10 h-8 rounded-md cursor-pointer"
                    onClick={onLogout}
                  >
                    تسجيل الخروج
                  </Button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
