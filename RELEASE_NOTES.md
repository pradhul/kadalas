# Kadalas v0.2.4

## Scan cursor, stable skips, Skip similar

- Incremental scans no longer miss same-day mail: independent `scanCursorAt`, `after:<epoch>` + 48h overlap, Approvals never advance the cursor, Rescan last 30 days.
- Skipped attachments stay skipped across rescans via stable keys; `review-state.json` union-merges across devices (tombstones for restores).
- **Skip similar…** on Review (Shift+S): sender / domain / subject / filename / type with live counts; Settings → Skip rules to pause, view, or remove. Never deletes Gmail or Drive mail.

**Build:** `npm run build:web` → `dist/`

Bundle: `/opt/cursor/artifacts/kadalas.bundle`

Screenshots: `docs/screenshots/screenshot-skip-similar-menu.png`, `docs/screenshots/screenshot-skip-rules.png`
