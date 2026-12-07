---
type: refactor
scope: ui
related_files:
  - frontend/src/components/editor/dialogs/keyboard-shortcuts-dialog.tsx:105
  - frontend/src/components/editor/dialogs/sticker-studio-host.tsx:10
  - frontend/src/lib/templates/types.ts:3
  - frontend/src/lib/templates/photo-templates.ts:1
---
مزامنة دليل اختصارات لوحة المفاتيح مع الاختصارات الفعلية (القص وتهذيب العزل ولصق العناصر وحركة كادر الكولاج)، وحذف الاسم المستعار المهمل `barcode-dialog.tsx` مع الربط المباشر بـ `StickerStudioDialog` وتنظيف التصنيفات الفارغة غير المستخدمة في قوالب الصور.
