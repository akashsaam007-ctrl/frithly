# Landing page source

Built with the design-taste-frontend skill (`.claude/skills/design-taste-frontend`), checked with its gate.

- `index.html` here uses relative paths. The shipped copy is `apps/web/public/landing/index.html`, with paths rewritten to `/landing/...`.
- To work on it: `cp -r .claude/skills/design-taste-frontend/assets design/landing/assets`, edit `index.html`, run the skill's checks, then copy `index.html` to `apps/web/public/landing/` and rewrite `assets/` and `logo.png` to `/landing/assets/` and `/landing/logo.png`.
- The home page shows it when `TEASER_MODE=0` (rewrite in `apps/web/next.config.ts`); otherwise the radar teaser stays.
