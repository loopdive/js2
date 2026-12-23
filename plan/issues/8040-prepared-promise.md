---
id: 8040
title: "Prepared IR path: Promise as a realm constructor family, first slice: identity, shape and the constructor's TypeErrors (§27.2)"
status: done
assignee: ttraenkler/claude-ir-promise
created: 2026-12-16
updated: 2026-12-16
completed: 2026-12-16
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7933, 7979, 7934, 7732, 7354]
---

# #8040 — Promise on the Prepared path (first slice)

## Problem

On the Prepared whole-program path (`TEST262_COMPILER_PATH=ir`, standalone) the identifier `Promise` was not in scope.
ES2015 census sample `/home/user/lanes/s15.jsonl` (main 68cde243, 2026-12-15, 1,200 files): `identifier "Promise" is
not in scope` 31 and `unknown class "Promise"` 18. test262's ES2015 list holds 399 files under `built-ins/Promise/`,
221 of them `flags: [async]` (they report through `$DONE` → `print`, read off the native stdout sink after the runner
calls the module's `__drain_microtasks`).

Measured before coding (census `--harness real`, main a68dffe5, 300 of the 399 files evenly spaced,
`.tmp/sub300.txt`): 0 pass; 257 stop at `Promise` (168 not in scope, 89 unknown class).

## Implementation Plan

The whole family (promise states, resolving functions, `then` with a job queue the runner drains, thenable adoption,
`print` for the async harness) is several slices; this one makes `Promise` a realm constructor family with the shape a
program can observe, and refuses by name everything that needs a promise.

Target structure, each piece beside its siblings:

- `src/shared/contracts/promise-members.ts` (new, foundation): `PROMISE_FAMILY`, the one table of the constructor,
  its statics and prototype methods with their `length` and abstract operations, as `reflect-methods.ts` and
  `keyed-collections.ts` are for theirs; the catalog spreads it into `familyRows`.
- `src/runtime/contracts/native-realm-catalog.ts`: the rows through `familyPrimitiveRows`, renamed `familyRows`
  (BigInt's and Symbol's shape: an identity-only constructor with its statics, a prototype with `constructor`, the
  methods and its own `@@toStringTag`). Its ids join the realm's value intrinsics. No catalog growth past the budget.
- `src/ir/program/builtin-prototype-keys.ts`: the `promise` family with its one constructor.
- `src/ir/program/dynamic-promise.ts` (new, ir-program): the constructor's construction arm in
  `dynamic-realm-construction.ts`'s switch: a call without `new` and a non-callable executor are the TypeErrors of
  §27.2.3.1 steps 1-2; a callable executor reaches CreateResolvingFunctions, the run-time abort by name.
- `native-realm-requirements.ts`: the held family (Symbol's shape: held whole where the IR reads a member).
- The family joins the existing family lists, beside the collections and buffers: the realm's read of
  `Promise.prototype` (`dynamic-member-access.ts`), the admitted object kind (`dynamic-value-kinds.ts`), the root's
  `toString` and the prototype's tag (`dynamic-value-chains.ts`, `dynamic-object-tag.ts`), a constructor argument taken
  as a carrier (`realm-static-call.ts`, so the lib's executor signature does not bind it).

Reuse: `familyRows`, `familyConstructor`, `typeErrorAnswer`, `holds`, the abort builder; no new runtime body, no new
contract, no backend change. The TypeError of a realm constructor's call without `new` was written out in each
family (collections, buffers, TypedArrays); it is one helper, `requiresNew` in `dynamic-realm-calls.ts`, next to
`typeErrorAnswer`, and Promise uses it (the existing families' message text and emitted code are unchanged).

Refused by name:

- `new Promise(executor)` with a callable executor: the run-time abort "new Promise(executor) needs the realm's
  promise states and job queue".
- `then`, `catch`, `finally` called (directly or through `.call`): the caller's abort "call through a value of a
  built-in the realm cannot call".
- The statics (`resolve`, `reject`, `all`, `race`, …) and `@@species`: the constructor's row is identity-only, so a read
  is the compile refusal "Promise.<name> is not reachable on this path yet (#7350 B3bc)".

Acceptance:

- Correctness: `tests/issue-8040-prepared-promise.test.ts` agrees with node on the identity, the descriptors, the
  members' `name` and `length`, the prototype's tag and the constructor's TypeErrors; the refusals above are named.
- No ES5 pass is lost (1,200-file sample `/home/user/lanes/s5.txt`).
- Code quality: one table of the members; the family is one more entry in each existing family list, no new
  mechanism; no catalog growth past its budget.

## Result

Census `scripts/ir-census/prepared-census.mts --harness real --jobs 1`, 2026-12-16. Base = main a68dffe5 (the clean
worktree `/home/user/wt-base`), branch = this change. "Lost" = passes on base, not on the branch.

| Set | Files | Base | Branch | Lost |
| --- | --- | --- | --- | --- |
| ES2015 `built-ins/Promise/`, 300 of the 399 evenly spaced (index i·399/300) | 300 | 0 | 12 | 0 |
| ES5 sample `/home/user/lanes/s5.txt` (base: `/home/user/lanes/s5.jsonl`, main 68cde243) | 1,200 | 959 | 979 | 0 |

The box was overloaded (six lanes, four cores): a row that timed out or whose census child was killed was re-run with
`--timeout-s 240` before counting. The base census of a68dffe5 (`/home/user/lanes/s5-main.jsonl`) was incomplete (343
of its rows timed out), so the ES5 guard compares with main 68cde243; no file passing in either base fails here.

After the review fixes and a merge of main 2a783022, the guard was re-run (2026-12-16, `--jobs 2 --timeout-s 240`)
against the completed base census of a68dffe5 (`/home/user/lanes/s5-main.fixed.jsonl`): 978 → 982 passes, 0 lost
(one row whose census child was killed passed on its re-run).

Passing on the branch: `constructor.js`, `executor-not-callable.js`, the prototype's `prop-desc.js` and the two
`S25.4.4.2`/`S25.4.5` shape files, `then`'s and `catch`'s `length`, `name`, `prop-desc.js` and `S25.4.5.*_A1.1_T1.js`.
Compile errors fall from 277 to 186; 50 async files now compile (the census does not run async files).

What stops the rest of the set (branch census): a static read (`Promise.all`, `resolve`, `race`, `reject`: 158), an
object-literal descriptor plan of the harness (23), `new Promise(executor)` (16), an unmodelled own key of the
identity-only constructor after `verifyProperty` deletes a property (11; DataView's `length.js` and `name.js` stop the
same way on main), a member's call (6).

## Next slice

First, cheap: let the identity-only constructor row hold its statics as function objects (158 of the set stop at a
static's read; the `length`/`name`/`prop-desc` files of `all`, `race`, `reject`, `resolve` might then pass: an estimate). Then:

a promise as a realm object with private slots (state, result, reactions), resolving functions as built-in function
objects with a record (the bound function's shape, `IR_CLOSURE_BIND`), `then`/`catch` and `Promise.resolve`/`reject`
with NewPromiseCapability over `%Promise%`, a job queue the realm stores and an exported `__drain_microtasks` whose
body the legalization writes (it calls program closures), and `print` into the native stdout sink for the async
harness. Then `all`/`race` and the species lookups.

`Promise.prototype.then` on a receiver that is not a promise is the run-time abort today; IsPromise fails there before
any capability is made, so it should throw the TypeError of §27.2.5.4 step 2 instead (the brand check every realm
method's receiver already has).
