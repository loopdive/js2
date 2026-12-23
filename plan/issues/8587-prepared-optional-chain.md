---
id: 8587
title: "Prepared: optional chaining on dynamic values"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
language_feature: optional-chaining
sprint: current
goal: ir-full-coverage
depends_on: [8384]
related: [1281, 2713, 7354, 8384, 8433, 8477, 8573]
assignee: "ttraenkler/nlib"
---

# #8587 — optional chaining on dynamic values on the Prepared path

## Problem

On the Prepared whole-program path (target standalone) `o?.a`, `o?.[k]`, `f?.()` and `o.m?.()` do not compile. Node's
own `lib/events.js` uses all of them. Of the 70 small JavaScript programs written for this issue, two compiled on the
base (main `1fe6d49b91`, 2026-12-22, which contains #8384).

## Implementation Plan

(Written after the first version of the code, before the review of it: the order the project asks for was not kept.)

### Mechanism

Where the value before a `?.` is `undefined` or `null`, the whole rest of the chain is skipped, not only the next link.
So a chain is lowered as one expression: its links in evaluation order, and everything after a `?.` in one branch.

- The test is `emitNullishTest` of #8384. The skipped branch yields `undefined`.
- Each link is the member read or the closure call that a plain `o.a` or `f()` on a dynamic value has.
- In `o.m?.()` the chain begins after `o.m`, but the call needs `o` as `this`: the member becomes the first link.
- What the taken branch learns about a name holds after it only where both branches agree, as for `&&` and `??`.

### Where the code goes

| Module                                            | Change                                                                          |
| ------------------------------------------------- | ------------------------------------------------------------------------------- |
| `src/ir/control-flow/optional-chain.ts` (new)     | the links of a chain and their lowering, next to `logical-select.ts`            |
| `src/ir/functions/function-object-lowering.ts`    | the dynamic member read becomes `dynamicMemberRead`, shared with the chain      |
| `src/ir/from-ast.ts`                              | asks the module; `lowerSkippableBody` is taken out of the two `??` lowerings    |
| `src/ir/functions/function-declaration-values.ts` | the `f` of `f?.()` is a read of the function's value                            |
| `src/ir/dynamic/source-dynamic-provenance.ts`     | a chain is a dynamic value                                                      |
| `src/ir/prepared-program/program-source-units.ts` | an awaited operand that holds a chain is dynamic (`lowersDynamic`)              |
| `src/ir/objects/delete-lowering.ts`               | refuses every link of a chain, not only the one after `?.`                      |

### Acceptance

Correctness: value, receiver, evaluation count and TypeErrors agree with Node. No test262 file that passes before fails
after. A program without `?.` keeps its bytes. What is not covered is refused by name.

Code quality: no second nullish test, member read or closure call; `from-ast.ts` does not grow; no budget grant.

## Result

Runs of 2026-12-22, base `1fe6d49b91` against this change.

- Of the 70 programs, 58 agree with Node and 12 stop by name; none gives a wrong answer.
- `scripts/ir-census/prepared-census.mts --harness real` on 69 test262 files that hold a chain: 0 pass before, 14 after.
  8 files that did not compile now stop at run time. 2 that did not compile now end in the compiler error below.
- Bytes: the programs without `?.` of the probe sets and rows 1 to 120 of `scripts/prepared-byte-identity.mts` are
  identical.

Tests: `tests/issue-8587-prepared-optional-chain.test.ts`.

## Not covered

- `(o?.g)()` and `(o?.g)?.()`: the call takes its `this` from inside the parenthesized chain. Refused.
- `delete` of any link of a chain (`delete o?.a`, `delete o?.a.b`), `super.g?.()`, `eval?.()`: refused, as without the chain or by their own rules.
- `o?.#p`: refused by the chain. Today the class is refused first; the check matters once private names compile.
- `a?.g()` in a class defined after the function that names it (#7842), and `(0)?.constructor` (reads of
  `Number.prototype`): the refusals of those reads without a chain.
- `const n = s?.length` at top level for a string `s`: the slot is a number, the value dynamic (#8433).
- `await Promise.resolve(1)` in an async function ends the compile with "prepared await operand contradicts its semantic
  type". It does so on the base without a chain. `optional-chain-async-square-brackets.js` and
  `optional-chain-async-optional-chain-square-brackets.js` now get that far.
- The ordinary pipeline lowers no chain here; it leaves `delete o?.a.b` to legacy.
- Size: a chain on a typed string is lowered over dynamic values. Two programs that compiled on the base with a typed
  read grew: `n = n + s?.length` in a function from 214 B to 43,380 B, the same read as a loop bound from 239 B to
  25,729 B (review probes, 2026-12-22). Keeping them typed needs one rule for "never nullish" that the lowering (the
  value's IR type) and the provenance (the checker's type, which JavaScript does not hold to) both follow.

## Review

An adversarial review of 2026-12-22 found these. Findings 1 and 2 have one cause: code asked for `questionDotToken`,
which only the link after `?.` has, where it meant `ts.isOptionalChain`.

1. A discarded chain that ends in a plain call was not skipped (`o?.f()();` with `o` null threw), and `o?.["n"]();`
   aborted. Fixed: `lowerCall` asks for a chain before anything else.
2. `delete o?.y.z` with `o` null threw, and `delete o?.y[k]` evaluated the key. Fixed: refused, as `delete o?.y` is.
3. `await (p?.x)` and `await (s?.length + 1)` ended in the compiler error above. Fixed: the awaited operand's type comes
   from the provenance; both are refused by name again.
4. `lowerNullish` kept its own copy of `lowerSkippableBody`. Folded.
5. The tests had no discarded chain with a plain last call and no `delete` below the first link. Added.
6. The comment in `lowerCall` named only `fn?.()`. Corrected.
