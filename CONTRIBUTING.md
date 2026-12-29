# Contributing

## Ground rules
- No runtime dependencies, no build step. The app must keep working by double-clicking `app/index.html` (classic `<script>` tags, no ES modules, no workers that need a server).
- Engine code lives in `app/engine/` as UMD-style modules. The same file runs in the browser and in Node tests.
- The detector receives only the observation. Never pass, attach or read `truth` inside `detector.js`.
- Display settings must never change detection results.
- Wording: say "candidate", "structured signal", "potential interference", "statistical outlier" or "simulated observation". Never claim an origin. Never call an uncalibrated score a probability.

## Workflow
1. Make a focused change.
2. Add or adjust a test in `tests/` (`node:test` + `node:assert`).
3. Run `npm test` (or `node --test tests/*.test.js`) and `node --check` on the files you edited.
4. Open the app, generate scenarios A–F, and check that the waterfall, candidates and exports still work.
5. Add a line under "Unreleased" in `CHANGELOG.md` for anything a user would notice.

## Style
Two-space indent, semicolons, `var`/function style inside the engine for broad browser support, and short comments that explain *why*.
