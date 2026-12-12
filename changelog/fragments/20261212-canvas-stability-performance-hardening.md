---
type: perf
scope: canvas
related_files:
  - internal/service/image_processor.go:251
  - internal/service/bg_removal_service_windows.go:119
  - internal/service/media_thumbnail.go:97
  - internal/service/ai_service.go:642
  - internal/repository/media_cleanup.go:447
  - frontend/src/components/editor/konva/konva-canvas.tsx:172
  - frontend/src/components/editor/canvas/editor-canvas.tsx:241
  - frontend/src/components/editor/canvas/canvas-quick-bar.tsx:96
  - frontend/src/components/editor/system/desktop-menu-bar.tsx:101
  - frontend/src/components/editor/toolbar/toolbar-image-filters.tsx:20
  - frontend/src/components/editor/workspace/app-dialogs-host.tsx:175
  - frontend/src/App.tsx:433
---
تحصين استقرار وثبات التطبيق وتسريع الأداء عبر مسارات Go/Wails v3 وReact 19/Zustand v5 وKonva: فحص ترويسة أبعاد الصور قبل الفك الكامل (`DecodeConfig`) وتطبيع اتجاه EXIF وإلغاء الفك المزدوج وحماية عمليات العزل والاستعدال من تقليم الذاكرة التلقائي، تسريع إصابات كاش المصغرات دون فتح الأصل، قفل تزامن تنظيف الوسائط وتقليم خرائط الجسر السحابي وكاش خطط AI، عزل اشتراكات Zustand بين وضعي الكولاج والحر وتقليص إعادة تصيير الشريط العلوي والشريط السريع، استخدام المصغرات الخفيفة `128px` في معاينات المرشحات مع تعميم حدود الأخطاء القابلة للتعافي على الحوارات الكسولة، وإزالة بطاقة الإدخال الطافية في منتصف الكانفاس الفارغ لإبقاء الورقة البيضاء نظيفة وتثبيت `React.memo` على `EditorCanvas`.
