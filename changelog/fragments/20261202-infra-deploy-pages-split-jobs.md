---
type: fix
scope: infra
related_files:
  - .github/workflows/deploy-pages.yml:22
---
فصل خط سير نشر GitHub Pages (`deploy-pages.yml`) إلى وظيفتين (`build` ثم `deploy` مع `needs: build`) لتفادي سباق فهرسة أرشيف `github-pages` عند تشغيل `actions/deploy-pages@v4` مباشرة بعد الرفع.
