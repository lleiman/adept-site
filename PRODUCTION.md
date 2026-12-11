# ADEPT.VISION — production runbook

## Source of truth (2026-12-11)

The December 3 redesign was restored from the running production service, including the actual HTML, CSS, client-side editor, and Express server. The bilingual release is based on that recovered design, not the superseded layout.

- Repository: lleiman/adept-site; production branch: main after verified fast-forward from restore-production-2026-12-03.
- Railway project: adept-site; production service: adept-site; domains: adept.vision, www.adept.vision.
- Persistent data: /data (existing volume); content.json, uploads and leads stay there. Never reset or replace the volume during code deployment.
- Recovery baseline deployment: 668719ef-e72d-4e32-a02a-d3981f1470d1; restored running build before bilingual release: 0588fd8c-9934-4c46-b879-256d1526e20e.
- Backup before localization: 5c923c11-f364-4510-bb60-daf74fed684e, 1011 MB (Railway volume backup).
- Staging: commit c13f090dd3c081059ca3ac363021a6bd954ca341, deployment 9be8dd66-50f5-4bbf-a5e7-ec24886919cb. HTTP smoke tests passed for RU and EN home, portfolio, Acoola, T-Bank × KHL, Dragon, sitemap, robots, APIs, locale selection, cookie priority, inline script syntax and source-file blocking. Staging has no production volume and is not a full visual/media regression test.

## Deployment gate

1. Check the production deployment commit and public homepage before editing. If they differ from GitHub, recover and reconcile first.
2. Back up the persistent volume before changing server or deployment configuration.
3. Work in a branch; deploy a separate staging service pinned to the exact commit. Test RU/EN URLs, legacy links, case media, editor, lead form, mobile layout, SEO, locale selection, and rollback.
4. After verification, fast-forward main and confirm production is on the intended commit. Do not publish an older layout.
5. Check production URL responses and logs; record release commit/deployment in the deployment history. Retain the previous successful build for rollback.

## Language policy

RU and EN use the same design and shared media. Explicit choice is stored in a cookie; country header takes priority over browser language when present. Without a trustworthy country header, use Accept-Language. See README for routes and editorial workflow. New cases require a reviewed English translation. Keep the Russian content store independent of translation dictionaries.

## Contacts and security

Existing POST /api/lead, disk storage, and mailto fallback are preserved. Do not place passwords, Telegram tokens, or lead records in the repository. Production server blocks direct access to internal source files and content JSON. The legacy /old archive remains password-protected, using the pre-redesign GitHub snapshot.

