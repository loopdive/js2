---
id: 8739
title: "Prepared path: a Script beside an eval of an empty text does not compile"
status: done
sprint: current
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
goal: ci-hardening
related: [7380, 8042, 8143, 8657]
---

# #8739: Prepared path: a Script beside an eval of an empty text does not compile

## Problem

`var g; g = eval(""); g = eval("1");` throws out of `compile()`, with the self-checks on and off: "startup source … has
invalid declared Script properties". `language/comments/hashbang/eval.js` fails for this reason.

An eval text that is empty or only a comment is a source with nothing to run and nothing to bind (invocation "none").
`validateCompleteProgram` counted every source that is not a called eval as a Script the realm starts with, so it saw two
Scripts and refused the declared properties of the real one. The realm planning
(`src/ir/program/native-realm-requirements.ts`) already counts only sources that bind something.

Found by compiling one Test262 file in 50 (1,119 files, 2026-12-23) with the self-checks on and off, on main with PRs
8620 and 8646 merged locally. With 8620 the program compiles when the checks are off, so this file was the only
difference between the two.

## Implementation Plan

- `src/ir/program/startup.ts`: `startupScripts(startup)`, the rule of the realm planning, next to `bindsRealm` which it
  uses.
- `src/ir/program/native-realm-requirements.ts` and `src/ir/program/validation.ts` call it; both own filters go.
- `createdProperties` keeps its stricter rule: the Script is the only source at all, or the only one that binds the realm.
  The two other uses of that exception (`ownsOnlyRealm`) are covered by `startupScripts` and go.

### Acceptance criteria

- The four programs of `tests/issue-8739-empty-eval-text-is-no-startup-script.test.ts` compile with the self-checks on,
  run, and agree with node; they are refused with the old count.
- Byte-identical output for the 805 programs of `scripts/prepared-byte-identity.mts`.
- Quality: one definition of which sources are startup Scripts.

## Results

2026-12-23, on main 9992f304:

- The four programs compile, run and agree with node. With the old count all four are refused.
- `language/comments/hashbang/eval.js` compiles with the self-checks on and off to the same binary, and its run returns.
  On main it throws out of `compile()` either way.
- 52 test files around eval and startup: no failure that main does not have. One test ran into its time limit on the
  loaded machine and passes alone, twice.
- 805 programs of `scripts/prepared-byte-identity.mts`: identical to main, self-checks off and on.

## Also found

`tests/issue-7363-prepared-eval-refusal.test.ts` ("a switch let") was red on main: the refusal has a more exact text since
#8137. The expectation follows. The red hashbang test in `tests/issue-7363-lexical-eval.test.ts` is a real fault, #8753.

`language/statements/class/definition/methods-gen-yield-weak-binding.js` throws "invalid created Script global property"
out of `compile()` with the self-checks on and off. A refusal should be a diagnostic, not an exception.
