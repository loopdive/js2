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

Review found a second failure on a86568080fab57. With fatal UTF-16BE,
stream `D8 00` and then `00 41`. The second call throws. A final `42` produces
`B` in Node 25.9.0, while the standalone decoder throws another TypeError.

## Implementation Plan

- In src/stdlib/encoding/decoder.ts, recognize utf-16be and unicodefffe.
  Use the existing streaming UTF-16 decoder for either byte order. Match
  Node's buffered byte after a split, malformed surrogate pair and keep
  the canonical encoding in fatal diagnostics. Keep utf-16 and unicodefeff
  little endian.
- Regenerate src/stdlib/generated/encoding-library.ts with
  scripts/build-realm-libraries.mjs. Avoid any new host imports.
- Compare Node and standalone Wasm output for the same program in
  tests/issue-10268-utf16be-text-decoder.test.ts. Include split byte order
  marks and surrogate pairs, malformed input, fatal errors, recovery and
  decoder reuse. Check every split of a malformed pair and continue after
  each exception. Include same-chunk and final-call errors as controls.
  Run the existing encoding regressions and repeat the seven original
  dispatcher callbacks to check module initialization.

## Result

The new Node comparison failed before the change. The generated library and
the import-free standalone Wasm program now agree with Node 25.9.0.
All six focused tests passed, including the four previous WASI cases.

The follow-up compared each return value and each exception name and
message through four calls per sequence, including reuse after an error.
On a86568080fab57 both the generated library and standalone Wasm differed
from Node 25.9.0 on the same 459 of 14,240 sequences (233 BE, 226 LE).
After the fix both matched all 4,240 boundary cases and 10,000 seeded
cases, including 8,222 expected exceptions per implementation. The decoder
now processes complete units locally and saves a byte on fatal errors only
when the invalid pair crossed a chunk boundary and the stream continues.

In the same standalone probe, 20 alternating warm measurements of 2,500
64-byte UTF-16BE chunks gave medians of 48.64 ms before and 36.33 ms after
on a shared machine. The probe grew from 227,112 to 229,971 bytes. These
measurements cover only the decoder probe.

The first expanded run passed 12 of 14 tests across four files. Both new
decoder checks and all four WASI encoding tests passed. The Axios closure
in `issue-6714-standalone-textencoder-u8-carrier.test.ts` failed with
`inst.exports.test is not a function` on both the patch and an isolated
rerun with unchanged sources at a86568080fab57. Both TextDecoder cases in
`issue-9755-private-names-of-libraries.test.ts` passed. Its Blob case hit
the 120 s limit and Vitest reported a worker timeout on `onTaskUpdate`.

After integrating ea111ca3, a second regression check exercised two
fatal errors in one stream. Node also coerces a numeric stream option
to boolean. The new comparison failed before this change. With the
updated option conversion, the import-free 220,682-byte decoder probe
and the generated library again matched all 56,960 calls in 14,240
sequences. The earlier timing and size comparison predates this merge.

The Blob case passed on the next run. The Axios test called a raw Wasm
export even though its untyped JavaScript return value uses the value
bridge. Calling the public export through wrapCompiledExports yields
the same seven bytes as Node. The import checks, original JS and expected
result are unchanged. All 14 tests passed in two focused runs (9 + 5),
with no worker errors. Typechecking and library regeneration checks passed.

In the original 900 s diagnostic on ab46d45bbfecd7, before the streaming
fix, the seven jsdom dispatcher tests passed in Node. Standalone compilation took 334.125 s
and the 30,631,471-byte module validated. Initialization reached the next
missing capability, fs. None of the seven callbacks ran in Wasm.
The diagnostic changed no published test or benchmark.
