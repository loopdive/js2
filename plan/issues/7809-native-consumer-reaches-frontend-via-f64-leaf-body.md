---
id: 7809
title: "Frontend-free native consumer reaches the TypeScript frontend through f64LeafBody (Math library source lowered at consume time)"
status: ready
created: 2026-12-05
updated: 2026-12-23
priority: high
feasibility: hard
reasoning_effort: high
task_type: bugfix
area: ir, stdlib
goal: ir-full-coverage
sprint: current
related: [3518, 7666, 7810]
---

# #7809 — The native consumer loads the TypeScript frontend through `f64LeafBody`

**Note for the #7666 and #3518 owners:** this is unassigned. The fix needs a design decision about where the pure
f64 leaf bodies are lowered.

## Problem

A Prepared program is meant to be consumed without the source frontend. The test
`tests/issue-3518-native-invocation-consumer.test.ts` checks this by replaying an encoded program in a fresh process
(`scripts/ir-whole-program-replay.mjs`), which records every module that process loads. Since #7619 (#7666, merge
`4726d385`, 2026-11-29) that process loads the TypeScript frontend through this import chain:

`src/ir/program-consumer.ts` → `src/ir/program-f64-leaves.ts` → `src/ir/math-runtime-providers.ts`
→ `src/codegen/math-helpers.ts` → `src/codegen/stdlib-selfhost.ts` → `src/frontend/builtins/build-ir.ts`
(`ts-api`, `src/ir/from-ast.ts`, the checker).

This is not only an import. `f64LeafBody` fills a leaf whose body is a `MathLibraryFunction` by calling
`lowerMathLibraryFunction`. That function parses the library's TypeScript source text and lowers it through from-ast,
at consume time. So moving an import does not fix it: the consumer needs the frontend for every program that uses a
Math source leaf.

#7619 landed while the replay row was already red for another reason (#7502, fixed in #7810), so nothing reported this.

## Evidence (main `1a5c3c3f`, 2026-12-05)

- Replaying the test's encoded call/apply program: `ok: false`, with two failures, "source frontend modules were
  loaded" and "TypeScript modules were loaded". The census lists `src/ir/from-ast.ts <- src/frontend/builtins/build-ir.ts`.
- Stub experiment: with #7810's fix applied, I replaced the `../codegen/math-helpers.js` import in
  `math-runtime-providers.ts` with placeholders and replayed the same program. Result: `ok: true`, 0 frontend
  modules, 0 TypeScript modules, the oracle row matches. So this edge is the only remaining one.
- #7810 pins the row as `… (pinned until #7809)`. The pin asserts this exact failure, and it fails once the edge is
  gone (checked with the same stub).
- The same edge reds `tests/issue-3518-native-realm-source-integration.test.ts` "decodes and executes in a fresh
  process with zero loaded TypeScript/frontend modules": #7813 pins it the same way, `… (pinned until #7809)`.

## Further import paths (main `dfa39cd247`, 2026-12-23)

Two cases of `tests/issue-3527-async-replay-oracle.test.ts` fail for the same reason and are not pinned. Their result rows
all match; only the ban on frontend modules fails. The report now lists more paths than the one above, so removing that
edge alone will probably not be enough (read from the report, not tried):

- `src/ir/self-hosted-ir.ts` → `src/frontend/builtins/build-ir.ts` → `src/ir/from-ast.ts`
- `src/ir/modules/module-bindings.ts` → `src/checker/type-mapper.ts` and `src/checker/oracle.ts`
- `src/ir/modules/update-retyped-bindings.ts` and `heterogeneous-module-bindings.ts` → `src/checker/oracle.ts`
- `src/ir/numeric/fmod-selection.ts` → `src/checker/oracle.ts`
- `src/frontend/builtins/prepare-object-create.ts` → `src/checker/index.ts`

## Fix options

1. **The producer lowers the leaves into the Prepared program.** Preparation (which owns the frontend) lowers each
   demanded Math source leaf to IR, or straight to its physical body, and carries the result in the Prepared program.
   The consumer then fills the leaf from that data. This changes the codec and the prepared bytes, and the validator
   must authenticate the carried bodies.
2. **The leaf IR is generated at build time.** A build step lowers `src/stdlib/math` to IR once and checks the
   result in as data, for example under `src/stdlib/math/`. `f64LeafBody` reads that data with no frontend. This needs
   a freshness gate so the generated IR cannot drift from the source.

## Acceptance criteria

- The replays of the call/apply program and of the realm-source program load no frontend and no TypeScript module.
  Remove both pins (the consumer row and the realm-source integration row); each row then asserts `ok`, and empty
  `typescriptModules`, `frontendModules` and `failures`.
- Math leaf programs (`tests/issue-7666-*`) keep their bytes (`check:prepared-bytes`) or change them on purpose,
  stated in the PR.
- Code quality: one lowering path for the leaves. No second copy of the Math lowering.
