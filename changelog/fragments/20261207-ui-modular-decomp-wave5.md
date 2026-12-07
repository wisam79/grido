---
type: refactor
scope: ui
related_files:
  - frontend/src/components/editor/properties/slot-size-fields.tsx:1
  - frontend/src/components/editor/properties/slot-properties.tsx:544
  - frontend/src/components/editor/dialogs/projects-dialog-modals.tsx:1
  - frontend/src/components/editor/dialogs/projects-dialog.tsx:883
  - frontend/src/components/editor/dialogs/refine-bg-helpers.ts:1
  - frontend/src/components/editor/dialogs/refine-bg-dialog.tsx:792
  - frontend/src/components/editor/print/print-dialog-helpers.ts:1
  - frontend/src/components/editor/dialogs/print-dialog.tsx:58
---
تفكيك الملفات الكبيرة في الواجهة (`slot-properties` و`projects-dialog` و`refine-bg-dialog` و`print-dialog`) إلى وحدات فرعية متماسكة (`slot-size-fields` و`projects-dialog-modals` و`refine-bg-helpers` و`print-dialog-helpers`) دون أي تغيير في سلوك المستخدم أو بوابات التحقق.
