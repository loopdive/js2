---
id: 10106
title: "Website: the browser build of the compiler needs node:crypto, so no deployment succeeds"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-27
priority: critical
horizon: s
feasibility: high
reasoning_effort: low
task_type: bugfix
area: website
goal: maintainability
---

## Problem

Since #8896 landed (2026-12-27, 11:55 UTC) every deployment of the website fails
in `vite build` (run 52105767902): `"createHash" is not exported by
"__vite-browser-external", imported by "src/compiler/artifact-hash.ts"`. The
last one that succeeded began at 11:34 UTC. No check of the merge queue bundles
the compiler for a browser.

## Implementation Plan

- `artifact-hash.ts` uses the SHA-256 that js2 already has in
  `src/stdlib/cryptography/` in place of `node:crypto`. The hashes stay the same.
- A test bundles the compiler for a browser, with the replacements of the
  website's Vite config, and expects no import of a Node.js module (2 seconds).

Acceptance: `build:playground` succeeds, programs compile on the built site.

## Result

The build succeeds, and snippets compile and run on the built site in Chromium.
Hashing 3 MB takes 30 ms. Only the profiles that an option asks for use the hash.
`tests/issue-10106-compiler-in-browser.test.ts` fails with the old import.
