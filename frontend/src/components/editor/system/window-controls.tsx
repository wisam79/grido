import { useRef, useCallback, useEffect } from 'react';

import { WindowSnapAssist } from '../../../../wailsjs/runtime/runtime';

/**
 * WindowControls — أزرار التحكم القياسية ثلاثية الأبعاد لنظام Windows 11 Fluent
 * (تصغير / تكبير واستعادة مع Snap Assist / إغلاق)
 * مطابقة لمقاسات ويندوز 11 الرسمية (46px × 32px) وألوان التحويم والـ Segoe Icons.
 */
interface WindowControlsProps {
  isMaximized: boolean;
  onMinimize: () => void;
  onMaximize: () => void;
  onClose: () => void;
}

export function WindowControls({
  isMaximized,
  onMinimize,
  onMaximize,
  onClose,
}: WindowControlsProps) {
  const snapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearSnapTimer = useCallback(() => {
    if (snapTimerRef.current) {
      clearTimeout(snapTimerRef.current);
      snapTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearSnapTimer, [clearSnapTimer]);

  const handleMaximizeMouseEnter = useCallback(() => {
    clearSnapTimer();
    // تفعيل Snap Assist بعد تحويم متأنٍ متعمد 800ms لمنع مضايقة المستخدم الراغب بالنقر السريع
    snapTimerRef.current = setTimeout(() => {
      try {
        WindowSnapAssist();
      } catch {
        // Safe fallback in non-desktop environments
      }
    }, 800);
  }, [clearSnapTimer]);

  const handleMaximizeMouseLeave = useCallback(() => {
    clearSnapTimer();
  }, [clearSnapTimer]);

  const handleMaximizeClick = useCallback(() => {
    // إلغاء مؤقت التقسيم فوراً لأن نية المستخدم صريحة: تكبير أو استعادة
    clearSnapTimer();
    onMaximize();
  }, [clearSnapTimer, onMaximize]);

  return (
    <div
      className="inline-flex items-stretch h-full select-none title-bar-controls z-(--z-quick-bar)"
      dir="rtl"
    >
      {/* زر التصغير Minimize */}
      <button
        type="button"
        onClick={onMinimize}
        className="w-[46px] h-full flex items-center justify-center text-foreground/80 hover:text-foreground hover:bg-foreground/10 active:bg-foreground/15 transition-colors focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
        title="تصغير"
        aria-label="تصغير"
      >
        <svg
          aria-hidden="true"
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path d="M0 5H10" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>

      {/* زر التكبير / الاستعادة مع دعم Snap Assist */}
      <button
        type="button"
        onClick={handleMaximizeClick}
        onMouseDown={clearSnapTimer}
        onMouseEnter={handleMaximizeMouseEnter}
        onMouseLeave={handleMaximizeMouseLeave}
        onContextMenu={(e) => {
          e.preventDefault();
          try {
            WindowSnapAssist();
          } catch {
            // fallback
          }
        }}
        className="w-[46px] h-full flex items-center justify-center text-foreground/80 hover:text-foreground hover:bg-foreground/10 active:bg-foreground/15 transition-colors focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
        title={
          isMaximized
            ? 'استعادة (انقر باليمين لتقسيم الشاشة)'
            : 'تكبير (انقر باليمين لتقسيم الشاشة)'
        }
        aria-label={isMaximized ? 'استعادة' : 'تكبير'}
      >
        {isMaximized ? (
          // أيقونة الاستعادة (Restore - مربعان متراكبان)
          <svg
            aria-hidden="true"
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <path d="M2.5 0.5H9.5V7.5" stroke="currentColor" strokeWidth="1" />
            <rect
              x="0.5"
              y="2.5"
              width="7"
              height="7"
              stroke="currentColor"
              strokeWidth="1"
              fill="none"
            />
          </svg>
        ) : (
          // أيقونة التكبير (Maximize - مربع واحد)
          <svg
            aria-hidden="true"
            width="10"
            height="10"
            viewBox="0 0 10 10"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <rect x="0.5" y="0.5" width="9" height="9" stroke="currentColor" strokeWidth="1" />
          </svg>
        )}
      </button>

      {/* زر الإغلاق Close - أحمر ويندوز 11 الأصلي #c42b1c */}
      <button
        type="button"
        onClick={onClose}
        className="w-[46px] h-full flex items-center justify-center text-foreground/80 hover:text-white hover:bg-window-close active:bg-window-close-active transition-colors focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
        title="إغلاق"
        aria-label="إغلاق"
      >
        <svg
          aria-hidden="true"
          width="10"
          height="10"
          viewBox="0 0 10 10"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
        >
          <path d="M0.5 0.5L9.5 9.5M9.5 0.5L0.5 9.5" stroke="currentColor" strokeWidth="1" />
        </svg>
      </button>
    </div>
  );
}
