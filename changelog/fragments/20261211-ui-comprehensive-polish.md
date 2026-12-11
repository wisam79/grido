---
type: fix
scope: ui
related_files:
  - frontend/src/App.tsx:356
  - frontend/src/components/editor/canvas/canvas-quick-bar.tsx:1
  - frontend/src/components/editor/canvas/image-crop-overlay.tsx:119
  - frontend/src/components/editor/canvas/editor-canvas.tsx:605
  - frontend/src/components/editor/canvas/use-image-drop.ts:375
  - frontend/src/components/editor/workspace/workspace-panel-rail.tsx:468
  - frontend/src/components/editor/properties/multi-selection-properties.tsx:450
  - frontend/src/components/editor/properties/panels/text/text-effects-tab.tsx:230
  - frontend/src/components/editor/dialogs/account/license-tab-content.tsx:132
  - frontend/src/components/editor/dialogs/print-dialog.tsx:1256
  - frontend/src/components/editor/document-scanner/components/document-list-item.tsx:50
  - frontend/src/components/editor/document-scanner/components/scanner-sidebar.tsx:278
  - frontend/src/components/editor/system/update-notifier.tsx:280
  - frontend/src/components/ui/blocks/fluent-slider-field.tsx:314
---

صقل شامل لواجهة المستخدم وتجربة التفاعل عبر أربع حزم متكاملة:
- **الكانفاس والتفاعل السريع:** منع اعتماد `Esc` لمسودة تحرير النص مع قناع `Escape` في `TextEditingOverlay`، ودعم لوحة المفاتيح لمعاينة الأصل في `QuickBar`، وحصر عرض `QuickBar` وشريط قص الصورة في حدود منفذ العرض مع نقل شريط القص عبر Portal إلى `CanvasOverlayHost`، وتوحيد حلقات التركيز وفواصل قائمة السياق وتوجيه المساطر وحدود التحديد.
- **الشلّ والألواح والمفتش:** تصحيح مؤشر اللوح النشط في `WorkspacePanelRail` وإتاحة قائمة الإعدادات للشاشات الضيقة وإضافة `aria-hidden` لشارات الاختصارات، وتفعيل بحث وتصفية الطبقات والأشكال، وإضافة توزيع العناصر وإلغاء قفل الكل في تحديد العناصر المتعدد ومنع بقاء معاينة المقارنة عالقة وإصلاح تداخل مفاتيح الخط والحدود في مفتش الخصائص.
- **الانطباع الأول والسحب والإفلات:** إضافة بطاقة البدء السريع عند خلو الورقة في الوضع الحر مرتبطة بفتح الصور وتصفح القوالب، وإظهار حدود إفلات حية للورقة وخانات الكولاج في `useImageDrop` و`EditorCanvas` مع تلميح مختصر للخانات الفارغة المتسعة في `KonvaCollageLayer`.
- **صقل Fluent 2 والحوارات والوصولية:** معالجة تعارضات RTL/LTR في حوارات الحساب والمشاريع، وإزالة أنماط `py-0.2` والألوان والطبقات الخام وتكبير أهداف النقر تحت 28px، وإتاحة إيقاف توليد VDP واستخدام `Progress` و`DialogFooter` القياسي في إشعار التحديث وإضافة تمرير رأسي وحقن `Input` القياسي لشاشة قفل الترخيص وتوحيد مكونات `ui/*` و`ui/blocks/*`.
