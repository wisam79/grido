import React, { useState, useEffect } from 'react';

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogCloseButton,
} from '@/components/ui/dialog';
import { Keyboard, ArrowUp, ArrowDown, Sparkle } from '@/components/ui/icons';
import { Separator } from '@/components/ui/separator';
import { WORKSPACE_EVENTS } from '@/lib/workspace-events';

interface ShortcutItem {
  label: string;
  keys: string[];
}

interface ShortcutCategory {
  title: string;
  items: ShortcutItem[];
}

export function KeyboardShortcutsDialog() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    // 🛡️ H15 من تدقيق 2026-10-08: تسجيل Ctrl+/ انتقل إلى المصدر الواحد
    // `hooks/use-keyboard-shortcuts.ts` (يملك كل المفاتيح العامة ويحرس الحقول
    // النصية). هنا يبقى مستمع الحدث فقط — بلا مالك ثانٍ للمفاتيح.
    const handleOpenEvent = () => setOpen(true);
    window.addEventListener(WORKSPACE_EVENTS.openShortcuts, handleOpenEvent);
    return () => {
      window.removeEventListener(WORKSPACE_EVENTS.openShortcuts, handleOpenEvent);
    };
  }, []);

  const categories: ShortcutCategory[] = [
    {
      title: 'التحرير والتنظيم',
      items: [
        { label: 'تحديد كافة العناصر', keys: ['Ctrl', 'A'] },
        { label: 'تراجع', keys: ['Ctrl', 'Z'] },
        { label: 'إعادة', keys: ['Ctrl', 'Y / Shift+Z'] },
        { label: 'تكرار العنصر', keys: ['Ctrl', 'D'] },
        { label: 'حذف العنصر المحدد', keys: ['Delete / Backspace'] },
        { label: 'تجميع العناصر', keys: ['Ctrl', 'G'] },
        { label: 'فك التجميع', keys: ['Ctrl', 'Shift', 'G'] },
        { label: 'نسخ العنصر', keys: ['Ctrl', 'C'] },
        { label: 'قص العنصر', keys: ['Ctrl', 'X'] },
        { label: 'لصق عنصر أو صورة', keys: ['Ctrl', 'V'] },
        { label: 'إلغاء التحديد', keys: ['Esc'] },
      ],
    },
    {
      title: 'الملف والتصدير والطباعة',
      items: [
        { label: 'إدراج صورة جديدة', keys: ['Ctrl', 'O'] },
        { label: 'إدراج دفعة', keys: ['Ctrl', 'Shift', 'O'] },
        { label: 'حفظ المشروع', keys: ['Ctrl', 'S'] },
        { label: 'تصدير صورة', keys: ['Ctrl', 'E'] },
        { label: 'طباعة المستند', keys: ['Ctrl', 'P'] },
      ],
    },
    {
      title: 'التحريك والمحاذاة',
      items: [
        { label: 'تحريك دقيق (العنصر أو كادر الخلية)', keys: ['الأسهم'] },
        { label: 'تحريك سريع (العنصر أو كادر الخلية)', keys: ['Shift', 'الأسهم'] },
        { label: 'تكبير/تصغير العنصر', keys: ['Alt', '↑/↓'] },
        { label: 'تكبير/تصغير بخطوة أكبر', keys: ['Alt', 'Shift', '↑/↓'] },
      ],
    },
    {
      title: 'الرؤية واللوحات الجانبية',
      items: [
        { label: 'تكبير الورقة (الكانفاس)', keys: ['Ctrl', '+'] },
        { label: 'تصغير الورقة (الكانفاس)', keys: ['Ctrl', '-'] },
        { label: 'تكبير واجهة البرنامج', keys: ['Ctrl', 'Shift', '+'] },
        { label: 'تصغير واجهة البرنامج', keys: ['Ctrl', 'Shift', '-'] },
        { label: 'استعادة حجم الواجهة (100%)', keys: ['Ctrl', 'Shift', 'Backspace'] },
        { label: 'الحجم الفعلي للورقة (100%)', keys: ['Ctrl', '1'] },
        { label: 'ملاءمة الورقة كاملة', keys: ['Ctrl', '0'] },
        { label: 'ملاءمة عرض مساحة العمل', keys: ['Ctrl', 'Shift', '0'] },
        { label: 'ملاءمة تلقائية', keys: ['Ctrl', 'Alt', '0'] },
        { label: 'المساطر', keys: ['Ctrl', 'R'] },
        { label: 'الشبكة', keys: ['Ctrl', "'"] },
        { label: 'الخطوط الإرشادية', keys: ['Ctrl', ';'] },
        { label: 'القوالب', keys: ['Ctrl', 'B'] },
        { label: 'الخصائص', keys: ['Ctrl', 'Shift', 'B'] },
      ],
    },
    {
      title: 'الأدوات ومسارات العمل',
      items: [
        { label: 'لوحة كل الأدوات', keys: ['Ctrl', 'K'] },
        { label: 'فتح أداة بالترتيب', keys: ['Alt', '1 … 9'] },
        { label: 'تبديل وضع العمل (كولاج / تعديل حر)', keys: ['Ctrl', 'Alt', '1 / 2'] },
        { label: 'وضع التركيز', keys: ['Ctrl', '.'] },
        { label: 'لوحة الاختصارات', keys: ['Ctrl', '/'] },
      ],
    },
    {
      title: 'أدوات القص وتهذيب العزل',
      items: [
        { label: 'ضبط الكادر الموضعي (اعتماد / إلغاء)', keys: ['Enter / Esc'] },
        { label: 'تدوير القص ±90°', keys: ['R / Shift+R'] },
        { label: 'قلب أفقي / عمودي في القص', keys: ['H / V'] },
        { label: 'شبكة التثليث في القص', keys: ['G'] },
        { label: 'حجم فرشاة تهذيب العزل', keys: ['[ / ]'] },
        { label: 'تحريك معاينة العزل', keys: ['Space + سحب'] },
      ],
    },
  ];

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogContent
        showCloseButton={false}
        className="w-[95vw] sm:max-w-[480px] max-h-[85vh] flex flex-col p-0 overflow-hidden bg-card border border-border/80 dark:border-white/10 shadow-fluent-16 rounded-xl font-cairo fluent-specular transition-colors duration-150 gap-0"
        dir="rtl"
      >
        {/* رأس النافذة الثابت */}
        <DialogHeader className="px-5 py-3.5 border-b border-border/40 bg-card/80 backdrop-blur-md shrink-0">
          <div className="flex items-center justify-between gap-2">
            <DialogTitle className="flex items-center gap-2 text-base font-bold text-foreground">
              <Keyboard className="text-primary w-6 h-6 shrink-0" weight="duotone" />
              <span>اختصارات لوحة المفاتيح</span>
            </DialogTitle>
            <DialogCloseButton />
          </div>
          <DialogDescription className="sr-only">
            قائمة اختصارات لوحة المفاتيح الكاملة
          </DialogDescription>
        </DialogHeader>

        {/* جسم النافذة القابل للتمرير بحدود ارتفاع محكومة */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-5 custom-scrollbar min-h-0 select-none">
          {categories.map((cat, catIdx) => (
            <div key={catIdx} className="space-y-2">
              <div className="text-xs font-extrabold text-primary flex items-center gap-1.5 px-0.5">
                <Sparkle className="opacity-70 w-3.5 h-3.5 shrink-0" weight="duotone" />
                <span>{cat.title}</span>
              </div>
              <div className="bg-muted/30 rounded-md border border-border/40 p-2 space-y-1">
                {cat.items.map((shortcut, itemIdx) => (
                  <React.Fragment key={itemIdx}>
                    <div className="flex items-center justify-between py-1.5 px-2 rounded-md hover:bg-muted/50 transition-colors text-xs">
                      <span className="text-foreground/90 font-medium text-xs">
                        {shortcut.label}
                      </span>
                      <div className="flex items-center gap-1.5" dir="ltr">
                        {shortcut.keys.map((key, i) => (
                          <kbd
                            key={i}
                            className="px-2 py-0.5 bg-background border border-border/70 rounded-md text-xs font-bold font-mono text-foreground shadow-2xs flex items-center justify-center min-w-8 h-6"
                          >
                            {key === 'الأسهم' ? (
                              <span className="flex items-center gap-0.5">
                                <ArrowUp className="w-3.5 h-3.5 shrink-0" weight="bold" />
                                <ArrowDown className="w-3.5 h-3.5 shrink-0" weight="bold" />
                              </span>
                            ) : (
                              key
                            )}
                          </kbd>
                        ))}
                      </div>
                    </div>
                    {itemIdx < cat.items.length - 1 && (
                      <Separator className="bg-border/30 my-0.5" />
                    )}
                  </React.Fragment>
                ))}
              </div>
            </div>
          ))}
        </div>

        {/* ذيل النافذة الثابت */}
        <div className="px-5 py-3 border-t border-border/40 bg-muted/20 text-center shrink-0">
          <p className="text-xs text-muted-foreground font-semibold flex items-center justify-center gap-1.5">
            <span>افتح النافذة بالضغط على</span>
            <kbd
              dir="ltr"
              className="px-2 py-0.5 bg-background rounded-md border border-border text-xs font-mono font-bold text-foreground shadow-2xs"
            >
              Ctrl + /
            </kbd>
          </p>
        </div>
      </DialogContent>
    </Dialog>
  );
}
