---
type: security
scope: build
related_files:
  - .github/workflows/release.yml:401
  - scripts/sign-update.mjs:176
  - frontend/src/components/editor/system/update-notifier.tsx:194
  - frontend/src/hooks/use-ai-enhance.ts:208
  - internal/service/ai_service.go:760
---
صقل مفصل التوزيع والأمان والموثوقية السحابية (`S-1`/`S-2` + تجربة انتظار AI): تحصين خط الإصدار `release.yml` بحارس fail-closed يرفض نشر إصدار بلا `.sig` عند ضبط `UPDATER_PUBLIC_KEY`، وإضافة وضع `--keygen` المتحقق ذاتياً إلى `scripts/sign-update.mjs`؛ وترقية `UpdateNotifier` بشارة تحقق أمني (`SHA-256` / `Ed25519`) وزر إعادة محاولة وتصحيح الوصولية وتوكنز التصميم؛ وتحديث `use-ai-enhance.ts` بمنحنى تقدم زمني صادق يكشف حالة التشغيل البارد (`Cold Start`) وزمن الخادم الفعلي وإشعار تبدّل المستند، مع ترجمة أوضح لأخطاء HTTP غير المنسقة ومهلة الاتصال في `ai_service.go`.
