---
id: 7663
title: "Prepared IR path: test rows that are red on main are brought in line with the compiler's node-checked behaviour"
status: done
sprint: current
created: 2026-11-28
updated: 2026-11-28
completed: 2026-11-28
priority: high
horizon: s
feasibility: easy
reasoning_effort: high
task_type: test
area: ir, testing
goal: ir-full-coverage
depends_on: []
related: [7354, 7471, 7609]
---

# #7663 — stale Prepared test rows

## Problem

The pre-push hook runs every root test file a branch changes. 23 rows in 12 Prepared test files, and the whole
of a 13th file, fail on `main` itself (`74ea32a671`), so every branch that touches one of those files cannot be
pushed. Most are "refuses …" rows that a later lowering, merged by another lane, overtook.

## Implementation Plan

1. Run each `tests/issue-{7354,7471,7486,7489,7561,7562,7609}-*.test.ts` alone on `origin/main`; list failing rows.
2. Probe each row's program against node in a fresh realm (right answer returns, a wrong twin throws).
3. Compiles and agrees: replace the refusal with an agreement row beside its siblings, or delete it where an
   existing agreement row covers the shape. Aborts at run time: assert the abort. Wrong value, trap, invalid
   Wasm or a throw out of `compile()`: leave the row red and report it.
4. Test files and this issue only; no compiler source. No refusal-text, count or hash pin is added; a pin on a
   touched row is dropped.
5. Code quality: one row per shape in the file that owns the shape, no new helper (the existing
   `agreesWithNode` / `abortsAtRunTime` / per-file `run`), no duplicate of a row that already exists elsewhere.

## Result

78 files run on `74ea32a671`, one per process (two in parts: `o2-accessors`, `7561-wrappers`). 65 green, 13 red.
After the change all 13 are green; no row is left red and none was found to be a real regression.

"ours" is the strict Prepared entry on `74ea32a671`; "node" is a fresh realm (`vm.runInNewContext`). Every
agreement below ran twice: node's answer returns, a wrong answer throws.

| File (`tests/issue-…`) | Row | Main now | node | Action |
| --- | --- | --- | --- | --- |
| `7354-c2-constructors` | refuses a member right operand (`({}) instanceof a.b`) | compiles; `"falsetruefalse"` for literal / instance / other | same | agreement row in the instanceof table |
| `7354-c2-constructors` | refuses in a program that names Symbol | `var Symbol = 1` that nothing reads is dropped as dead, the rest compiles: `"falsetrue"`; with `Symbol` read it still refuses | same | agreement row for the unread var; refusal row for the read one, text pin dropped |
| `7354-f0-dead-top-level-bindings` | keeps a binding when its `-` runs a user valueOf | compiles; valueOf runs (`n` is 1), the throwing one throws | same | two agreement rows (counter with a wrong twin; the throw) |
| `7354-f0-…` | keeps a binding when its `-` converts a function | compiles and returns; `String(x)` is `"NaN"` | same | agreement row; the pass's own unit row now lists `-function () {}` as kept |
| `7354-f0-…` | refuses for-in over the global object | compiles; ends at the run-time abort (`ownKeys` of the sealed global object, #7609) | returns | "aborts at run time" row |
| `7354-f0-…` | the elision cannot change the real gate's verdict (4 option sets) | the same for-in program aborts while instantiating, outside the test's `try` | returns | the loop names that one program as the abort; every other program must still answer as node, and a trap anywhere else now fails (it counted as "threw" before) |
| `7354-fa-function-values` | refuses `arguments` aliasing a written parameter | still refuses, by #7562's text | — | kept as a refusal, text pin dropped |
| `7354-h-script-var-dynamic-home` | refuses a script var passed to Math.abs | compiles (#7564 converts the argument): `Math.abs(x)` is 3 for -3 | same | agreement row |
| `7354-h2-written-function-declarations` | refuses a increment of the name (`f++`) | compiles; `String(f)` is `"NaN"` | same | agreement row |
| `7354-m-refusals` | refuses G45: `v.a += 1`; `v.a++` | compile (O7); `"3,x1"` for a number and a string member | same | both deleted; one agreement row in `7354-o7-compound-member` |
| `7354-o-objects` | refuses what the later steps build (first half: a returned local object) | compiles; `f().a` is 1 | same | agreement row; the second half (Boolean member) still refuses and is unchanged |
| `7354-o5-for-in` | whole file fails to load | the hand-built kernel fixture lacks the `objects` operand #7609 added | — | fixture passes `objects: []` (its kernel holds no identity-only object); all 23 rows run and pass |
| `7354-p-parameter-contracts` | refuses `arguments` | still refuses under these options, by another text (a physical-setup gap for `js.closure.arguments-length`) | — | kept as a refusal, text pin dropped |
| `7354-r-provider-census` | refuses a selected native provider that is neither a string provider nor a runtime callable | the row picks the first such provider, now `backend.f64.abs`, which #7564 admits by design (an inline backend op joins no support row) | — | the row picks a `native-managed` provider, which is still refused; text pin dropped. See "For review" |
| `7354-str2-to-string` | refuses `new String` | compiles (#7561) | — | deleted: `7561-wrappers` "typeof, truthiness, valueOf and toString of the three wrappers" and its siblings cover `new String("a")` |
| `7354-t-truthiness-null` | refuses an operand value with a typed number left operand (`n && c`) | compiles; 7 / 0 / NaN for 5, 0, NaN | same | agreement row |
| `7354-t-…` | refuses a typed number left operand of an unused `&&` / `\|\|` | compiles; the right operand runs for 1, 0, NaN, -0, 2 as in JavaScript (`"11112"`, `"01233"`) | same | two agreement rows |
| `7354-t-…` | refuses a primitive wrapper's ToPrimitive | still refuses, by the loose-equality gap (the wrapper exists since #7561) | — | kept as a refusal, text pin dropped |
| `7471-prepared-delete` | refuses `this`'s member (`delete this.x`) | compiles; run-time abort (sealed global object, #7609) | returns | "aborts at run time" row |

Soundness probes around the two instanceof rows (all on main, none a wrong value): `F.prototype = q.__proto__`
and `= q.constructor.prototype` with a literal on the left abort at run time (node: `true`); `F.prototype = null`
gives the TypeError as node; a `Symbol.hasInstance` override refuses (`Symbol` is not in scope).

### Real regressions

None found.

### For review

- `7354-r-provider-census`: after #7564 the census accepts an inline backend provider (`backend.f64.abs`) added to
  a program that never calls it, because such a provider joins no support row. The row no longer asserts that
  this is refused. Whether an unused inline provider should be refused is #7564's decision, not this issue's.
- `7354-p-parameter-contracts`: `arguments.length` without the runner's options refuses with a physical-setup
  gap rather than a named lowering refusal. It is a refusal, so the row holds; the text suggests a missing
  provider under those options.
