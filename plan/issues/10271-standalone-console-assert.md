---
id: 10271
title: Run console.assert in standalone programs
status: done
completed: 2026-12-28
created: 2026-12-28
priority: high
reasoning_effort: medium
feasibility: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [7709, 9761, 10247]
---

## Reproduction

Stylelint's `validateTypes.mjs` reads `console.assert` in `assertString`.
The standalone console rejects the unmodelled member even when the
condition holds. The hostless TypeScript declaration also rejects
`console.assert(false, "message")` with diagnostic 2339.

## Implementation Plan

- Register a demand-selected realm library beside console tasks. Keep
  native output methods and their ABI unchanged. Declare the method on
  the hostless Console interface.
- Capture the original console and intrinsics at installation. On a
  falsy condition call its current warn method with the assertion prefix
  and message arguments. Let warn handle formatting and exceptions.
- Select the existing formatting library from the message arguments,
  allowing a spread argument to supply both condition and message.
- Regenerate `library-facts.ts` with `scripts/build-library-facts.mts`
  and check that the audit includes `console-assert` among the libraries
  that leave unrelated built-ins unchanged.

## Verification

On 2026-12-28 all 30 tests in `tests/issue-7709-prepared-console.test.ts`
passed. The generated realm libraries matched their sources. The suite
compares output to Node 25.9.0, including missing messages, non-string
values, format strings and object inspection. It checks detached calls,
property descriptors, changed intrinsics and replaced methods on WasmGC
and Linear Memory, plus demand with a shadowed console and plain logging.

The library freshness test caught a missing digest for `console-assert`.
After regeneration all 39 tests in `tests/issue-10137-library-facts.test.ts`
passed. Both generated library checks passed.

This change covers console behavior only. The package benchmark still
needs its own full validation.
