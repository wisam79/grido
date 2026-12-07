---
type: fix
scope: build
related_files:
  - .github/workflows/deploy-pages.yml:56
  - internal/service/updater.go:240
  - scripts/docs-gate.mjs:795
---
تنزيل أصل التوقيع `grido-checksums.txt.sig` واستضافته في `/api/signature` وحقن حقل `signature` داخل `/api/version` الثابت في `deploy-pages.yml` مع تحقق تشفيري إلزامي ضد `UPDATER_PUBLIC_KEY` قبل النشر، وإضافة مسار احتياطي إلى `/api/signature` في `updater.go` وبوابة `UPD-2` في `docs-gate.mjs`.
