---
id: 10268
title: "Decode UTF-16BE in the standalone TextDecoder"
status: done
completed: 2026-12-28
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
goal: npm-library-support
related: [9339, 4299]
---

## Reproduction

The jsdom 30.0.1 dispatcher loads @exodus/bytes 1.15.1. Its fallback/utf16.js
creates two UTF-16BE decoders at module scope. With a 900 s diagnostic limit
on 54cb14dc71e623 the standalone program compiled in 289.858 s and validated,
then threw a RangeError for utf-16be before any of seven tests could run.
Node can decode [0, 65] as A.

## Implementation Plan

- In src/stdlib/encoding/decoder.ts, recognize utf-16be and unicodefffe.
  Use the existing streaming UTF-16 decoder for either byte order. Consume
  pending bytes before reporting malformed input and keep the canonical
  encoding in fatal diagnostics. Keep utf-16 and unicodefeff little endian.
- Regenerate src/stdlib/generated/encoding-library.ts with
  scripts/build-realm-libraries.mjs. Avoid any new host imports.
- Compare Node and standalone Wasm output for the same program in
  tests/issue-10268-utf16be-text-decoder.test.ts. Include split byte order
  marks and surrogate pairs, malformed input, fatal errors, recovery and
  decoder reuse. Run the existing encoding regressions and repeat the
  seven original dispatcher callbacks to check module initialization.

## Result

The new Node comparison failed before the change. The generated library and
the import-free standalone Wasm program now agree with Node 25.9.0.
All six focused tests passed, including the four previous WASI cases.

In the 900 s diagnostic on ab46d45bbfecd7 with this decoder the seven
jsdom dispatcher tests passed in Node. Standalone compilation took 334.125 s
and the 30,631,471-byte module validated. Initialization reached the next
missing capability, fs. None of the seven callbacks ran in Wasm.
The diagnostic changed no published test or benchmark.
