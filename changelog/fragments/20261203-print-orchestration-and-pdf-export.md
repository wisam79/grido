---
type: feat
scope: print
related_files:
  - frontend/src/components/editor/print/use-printer-plan.ts:1
  - frontend/src/components/editor/print/use-print-export.ts:55
  - frontend/src/components/editor/dialogs/print-dialog.tsx:545
  - frontend/src/components/editor/dialogs/export-dialog.tsx:290
  - frontend/src/lib/export/export-cmyk.ts:1
  - frontend/src/lib/export/export-project.ts:77
  - internal/server/asset_server.go:477
---
صقل مفصل الطباعة وإخراج المطبعة (`P-PRINT-ORCH` وربط PDF): استعلام خطة الطابعة المسبقة (`ResolvePrinterPlan`) عبر `usePrinterPlan` وعرض تنبيهات الرفض أو التصغير/البديل والمساحة القابلة للطباعة داخل `PrintDialog` قبل بدء الطباعة، وإضافة شريط حالة السبول الحيّ وزر «إلغاء المهمة» الصريح المربوط بـ `CancelSpoolJob`/`CancelPrintJob` دون إغلاق الحوار، وربط محرك تصدير PDF (sRGB بمقاس فيزيائي دقيق وخطوط قص متجهة) في كل من `PrintDialog` و`ExportDialog` مع دعم فلتر وMIME `.pdf` في `asset_server.go` و`downloadBlob`.
