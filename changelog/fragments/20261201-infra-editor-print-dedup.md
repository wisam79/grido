---
type: refactor
scope: infra
related_files:
  - frontend/src/components/editor/canvas/quick-bar/use-hold-to-preview-original.ts:16
  - frontend/src/lib/store/slices/collage-slice.ts:645
  - frontend/src/lib/canvas/image-dimensions.ts:187
  - frontend/src/components/editor/properties/shared-controls.tsx:20
  - frontend/src/components/editor/properties/element/shared/image-filter-grid.tsx:10
  - internal/service/printer_gdi_windows.go:779
  - internal/service/print_cmyk_tiff.go:63
  - internal/service/backup_archive.go:48
  - frontend/src/hooks/use-autosave.ts:67
  - frontend/src/components/editor/print/use-print-export.ts:250
  - file_open_inbox.go:13
---
توحيد حساب تباعد الكولاج وقياس الصور المحلية وشبكة مصغّرات المرشحات، وإزالة الأدوات والأغلفة غير المستدعاة، وجمع مقاسات Windows في جدول واحد.
إصلاح استعادة المسودات الفارغة والنسخ الاحتياطي بوسائطه، وهندسة A4 وإلغاء إرسال الطباعة، واستعادة موضع النافذة وتسليم ملفات الإقلاع.
عزل معاينة الأصل عن الحفظ والتصدير، وحماية التركيز والاختصارات وملكية القص واللصق والتراجع، وتقليل إعادة بناء كاش الفلاتر والرسم والمحاذاة وتوازي فك ترميز الصور.
