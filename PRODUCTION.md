# ADEPT.VISION — production baseline

Verified 2026-12-11: the active design is the December 3 build, restored via Railway deployment `a533a3da-5935-4f44-b793-420bb82413e2` from `668719ef-e72d-4e32-a02a-d3981f1470d1`. The live homepage headline is «Досоздаём то, что не сняли»; sections include the T-Bank × KHL before/after, three production formats, team, media and blog.

**Do not deploy main:** GitHub main contains a superseded layout and English localization prepared against that layout. It is not an accurate source for production. Do not merge this branch or publish until the actual deployed source has been recovered and compared.

Railway production: project `adept-site`, service `adept-site`; domains adept.vision and www.adept.vision. Content and media are persisted on `/data`; never reset content or delete the volume. Back up before source changes.

Release gate: verify Russian and English homepages, navigation, before/after comparison, portfolio/case pages, media, editor, contact links, metadata, sitemap, robots, explicit locale selection, mobile layout and rollback. Keep a verified release commit corresponding to each Railway deployment.

English status: translation of earlier cases is preserved in locale-en.json; new homepage copy must be localized against the December 3 design. English is not live as of this checkpoint.
