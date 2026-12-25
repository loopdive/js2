---
id: 7684
title: "Compile acorn with the IR path only (Prepared whole-program path, standalone)"
status: ready
sprint: current
created: 2026-12-02
updated: 2026-12-25
priority: high
horizon: xl
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
depends_on: [7369]
related: [7354, 7349, 7350, 7352, 7369, 7380, 7579, 7609, 7681, 7685, 7686, 7687, 7688, 7689, 7690, 7691, 7692, 7693, 7694, 7695, 7696, 7697, 7698, 7699, 7700, 1710, 1712]
assignee: "ttraenkler/a1"
---

# #7684 — acorn through the Prepared path (umbrella)

This issue lists the children, defines the milestones and their acceptance, and holds the wall map. Code lands
in the children; each child writes its own `## Implementation Plan`.

## Goal and milestones

Pinned acorn 8.16.0 (`tests/dogfood/fixtures/acorn-8.16.0.tgz`, entry `package/dist/acorn.mjs`, 6,266 lines)
compiles through `compile` of `src/test262/test262-prepared-entry.ts`, and the binary parses real input with zero
imports. Every compile that counts toward this issue uses exactly this option set (exported once, as
`PREPARED_OPTIONS`, by #7696's tool; a pass under other options is not a pass):

```js
{ fileName: "acorn.js", target: "standalone", skipSemanticDiagnostics: true, allowJs: true,
  wholeProgram: { kind: "prepared-program-required", version: 1 } }
```

- **M1 — script form** (lead decision, 2026-12-02). The dist file with only its export list removed, followed by
  a script driver. A script `var` already has an IR-owned home, so M1 needs neither module storage nor an export
  ABI.
- **M2 — module form.** The unmodified file, imported by a typed driver source that imports `parse` and exports
  one numeric function. Needs #7685. Acceptance: M1's criteria 2–5, with the checks inside that function.

### The M1 driver and acceptance

The program is `acorn script form + driver`, one Script source. No AST crosses the Wasm boundary: the driver is
generated on the Node side from the oracle's AST (node-acorn on the same pinned tarball) as a list of checks, and
the binary's only observable result is whether it completes.

```js
// driver for the input "let x = 1" (generated; excerpt)
var ast = parse("let x = 1", { ecmaVersion: 2022 });
if (ast.type !== "Program") throw 1;
if (ast.start !== 0) throw 2;
if (ast.end !== 9) throw 3;
if (ast.body.length !== 1) throw 4;
if (ast.body[0].type !== "VariableDeclaration") throw 5;
// … one check per own field of every node …
```

What the generator checks:

- **Every own field of every node**, positions included (`start`, `end`, and `loc` / `range` when the options ask
  for them), `raw`, `value`, `sourceType`; for an array its `length` and every element.
- With the value rules of `tests/dogfood/ast-diff.mjs` (the #1712 comparison): a RegExp `value` through
  `regex.pattern` and `regex.flags`, a BigInt by its string (`bigint`).
- **An invalid input** per run: the driver wraps `parse` in `try/catch` and checks the thrown `SyntaxError`'s
  `pos`, `loc.line`, `loc.column` and `message` against the oracle's. `raise` is a path valid inputs never run.
- **The oracle's own options per corpus file**: `sourceType: "module"` for the three `*.module.js` files, as
  `acorn-corpus.mjs` chooses them.

M1 is met when, on one recorded head:

1. the compile succeeds with **zero abort bodies** (an *abort body* is a function the path could not lower and
   replaced with a run-time abort), or each remaining one is named in the record with the reason it is off the
   parse path (today that would be `Parser.extend`, B5);
2. `new WebAssembly.Instance(module, {})` completes: no trap, no uncaught throw, zero imports;
3. with one deliberately wrong check appended, the same program fails, so a pass is not an empty run;
4. the invalid-input driver completes;
5. 2–4 hold for the generated drivers of all 20 files in `tests/dogfood/corpus`.

An uncaught `throw <n>` reaches the host as an opaque `WebAssembly.Exception`, so a failing run does not name its
check. #7696's tool names it by bisecting: it regenerates the driver with a prefix of the checks.

## Children

Each lane plans and implements its own issue. Critical path of M1, in the order a run meets the stops:
**#7695** (nothing can be measured on the whole file without it) → compile walls → **#7692** → **#7693**,
**#7694** → **#7369 R2 `exec`**, which needs #7694's arrays.

| Child | Mechanism | Walls it owns (tables below) | Milestone |
| --- | --- | --- | --- |
| #7695 | compile time on a 6,000-line program | D | M1, **first** |
| #7689 (S1 literal as a value; S4 `new RegExp(string)` as #7698 / #7699) on #7369 | RegExp as a value, `.test` | A3, A4 | M1 |
| #7369 R2 (another lane) | `exec`: 10 uses, on the tokenizer path. Parked there "until Prepared arrays reach main": **depends on #7694** | — | M1 |
| #7686 | a conditional whose arms have different carriers joins on the dynamic carrier | B1 | M1 |
| #7687 | a local's storage is the join over all its stores; implicit dynamic → typed flows | B2 | M1 |
| #7688 | ES5 constructor functions, `new` on a callee that is not a plain name | B3, C4 | M1 |
| #7690 | update and compound assignment in value position (prefix 4, postfix 1, `+=` 2) | lead census | M1 |
| #7691 | tail: labelled-statement tail, `Object.hasOwn`, `\|\|` with a closure operand, a parenthesised initializer, `toString` / `Symbol` scope, the abort body of `Parser.extend` | A5, A6, A7, B5, B6 | M1 |
| #7692 | computed keys on ordinary objects | C1, B4 | M1, **first run-time stop** |
| #7693 | strings as dynamic values: `length`, index, `String.prototype` methods | C2 | M1 |
| #7700 | the string arms that take or return a RegExp or an array: `replace`, `split`, `match` | C2 | M1 |
| #7694 | arrays as dynamic values: `Array.prototype` methods | C3 | M1 |
| #7697 | `parseInt`, `parseFloat`, `BigInt` as built-in global values (slices of #7350) | B7 | M1 |
| #7696 | the M1 driver generator and the wall census as committed dogfood tools (this lane) | — | M1 |
| #7685 | ES-module `var` gets the script-var home; export ABI | A1, A2 | M2 |

Ownership notes: B5 (`arguments[i]`) is #7691's to make harmless for M1; the general indexed `arguments` object
stays #7681. A6 is a parenthesis bug, not a missing carrier: the fix belongs where a carrier is chosen for an
initializer (skip `ParenthesizedExpression` for every initializer), not in an arm for function expressions.
`.length` (78 uses) is answered by the receiver dispatch #7693 and #7694 share; on an array it passes today.

## Wall map

Head `origin/main` `e773924b8e`, 2026-12-02, Node 22.23.5, standalone, Prepared entry with
`{ fileName: "acorn.js", skipSemanticDiagnostics: true, allowJs: true }`. Two sources, named per table:

- **Lead census**: a local probe that records a refusal and continues (per top-level statement and per closure
  body, first refusal each). Numbers as sent by the lead session.
- **A1 probes** (this lane), none committed:
  - *peeling*: after each program-level refusal, every site of that construct in a copy of acorn is rewritten to
    something the path accepts (each RegExp literal to `(void 0)`, …) and the compile is repeated; the peeled
    copy is a measuring device, nothing is claimed for it;
  - *prefixes*: the peeled copy cut after N top-level statements;
  - *micro-probes*: one mechanism per 3–10 line script (each with a function value, as acorn has), compiled and
    executed with no imports;
  - static counts from a TypeScript-AST census of the pinned file.

The two censuses agree where they overlap (ternary 14–16 bodies, typed-local stores 7–11, indirect `new` 3,
element store 1–2); the A1 body counts are lower because they cover 300 of 420 statements.

### A. Program-level stops (the compile fails) — A1 peeling, in the order the file meets them

| # | Refusal on main | Construct | Sites (static) | Owner |
| --- | --- | --- | ---: | --- |
| A1 | `type-resolution-unsupported: module binding astralIdentifierCodes has no exact typed storage: not-direct` | a top-level `var` of an ES module that holds no number or boolean. Script form does not have this stop | 77 of 100 declarators, 13 initializer kinds; lead census: 75, cascading into 298 of 321 statements | #7685 (M2). [#7715](https://github.com/loopdive/js2/pull/7715) (another lane, open) admits array and string literals only: 13 of 77 |
| A2 | `presentation-unsupported: source unit, export ABI and actual function-space export must join exactly`; for `export function` of an untyped function `…complete synchronous numeric or Boolean function declarations are required` | a binding that is not a typed numeric function is exported, or imported by another source | 1 export list, 22 names | #7685 (M2) |
| A3 | `regexp-constructor-unsupported: RegExp literal has no provider` | RegExp literal as a value | 15 (6 top-level) | #7689 |
| A4 | `unknown-class-construction: unknown class "RegExp"` | `new RegExp(…)` | 5 (3 top-level) | #7689 |
| A5 | `logical-value-unsupported: operator '\|\|' right operand of closure(dynamic,dynamic)->dynamic has no dynamic carrier` | `Object.hasOwn \|\| (function…)`, `Array.isArray \|\| (function…)` | 2 | #7691 |
| A6 | `operand-coercion-unsupported: proven dynamic binding 'hasOwn' initializer has no supported carrier` | the same two initializers once A5 is gone: a *parenthesised* function expression as a `var` initializer is refused, the unparenthesised one compiles | 2 | #7691 (not in the lead census: it is behind A5) |
| A7 | `body-shape-rejected: identifier "Symbol" is not in scope` | `if (typeof Symbol !== "undefined") pp[Symbol.iterator] = …` at top level | 1 statement | #7691 |

After A3–A7 are peeled from the script form, the program-level stops end and the compile reaches emission.

A2, measured with two-file programs (A1 probe): a typed numeric function imported by a typed driver compiles and
runs (`run() = 2`); an untyped `export function` and an exported constructor are refused. Inside one Prepared
program no dynamic value has to leave the binary, so M2 can keep the Wasm exports numeric and treat an import as
a second name for the exporter's binding.

### B. Abort bodies (the compile succeeds; the function traps when called)

A1 prefix: peeled script, first 300 of 420 top-level statements (4,337 lines), 272 functions emitted, 32 abort
bodies; 4 are artefacts of the probe (3 × a constructor declared after the cut, 1 × `.test` on a peeled RegExp).
Lead census, whole script form: about 300 closure bodies, 49 fail.

| # | Refusal | A1 (300 stmts) | Lead (all) | Example | Owner |
| --- | --- | ---: | ---: | --- | --- |
| B1 | `ternary branches have different types (string vs dynamic)`, `(f64 vs dynamic)`, `(dynamic vs dynamic<tag:0>)` … | 14 | 16 | `pp$8.parseTopLevel` | #7686 |
| B2 | `assignment to "cur" (f64) got dynamic`, `(i32) got dynamic`, `(dynamic) got externref`, `compound assign RHS has no numeric carrier`, `local … bound as an unboxed f64` | 7 | 13, plus 18 implicit flows | `getLineInfo`, `isInAstralSet` | #7687 |
| B3 | `only direct constructor names supported in slice 4`; `unknown class "X"` | 3 | 3 + 4 | `Parser.parse`: `new this(options, input)` | #7688 |
| B4 | `element store on externref not in IR scope` | 2 | 1 | `getOptions`: `options[opt] = …` | #7692 |
| B5 | `arguments object beyond arguments.length` | 1 | 1 | `Parser.extend` (not on the parse path) | #7691 (general mechanism: #7681) |
| B6 | `identifier "toString" is not in scope` | 1 | 1 | the `isArray` fallback closure | #7691 |
| B7 | `direct call to "parseInt" has no exact AST-site plan`; `identifier "BigInt" is not in scope` | micro-probe | — | `parseInt` 3 sites, `parseFloat` 1, `BigInt` 2 | #7697 |
| — | value-position prefix update 4, postfix 1, `+=` 2 | — | 7 | | #7690 |
| — | labelled-statement tail | — | 1 | | #7691 |

Each count is the *first* refusal of a body. A body that owns two walls shows only one; the count of bodies behind
a fixed wall is known only after that child lands, which is why every child re-runs the census (#7696).

### C. Run-time aborts (the function is lowered; one arm of a dynamic operation ends the program)

Not visible to a compile-only census. The 300-statement prefix carries 3,993 abort sites in 224 functions; most
are arms acorn never takes (1,560 × "`Object.prototype.valueOf` of a primitive whose wrapper the realm does not
hold"), so the count is not a measure. What executes is. A1 probes, each compiled and run:

| # | What ends the run | Probe result | Uses in acorn (static) | Owner |
| --- | --- | --- | ---: | --- |
| C1 | the peeled prefix traps in module init at `keywords[name] = new TokenType(…)` (`kw`): "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold" | `d[k] = v` on `{}` with a run-time string key traps; a read `types[k]` of a present key passes | 21 computed-key writes | #7692 |
| C2 | `s.length` of a dynamic string: "member read 'length' of a string needs its own length and index properties" | `.length`, `.slice`, `.indexOf`, `s[i]` trap; `.charCodeAt`, `String.fromCharCode` pass | `.length` 78 (strings and arrays), `.slice` 39, `.indexOf` 21, `.charAt` 6, `.replace` 6 | #7693 |
| C3 | `a.push(x)` on an array literal traps in the dynamic method call | `push`, `pop` trap; `a[0] = x`, `a.length`, index read pass | `.push` 45, `.pop` 13 | #7694 |
| C4 | `new this(…)` | traps (B3's abort body) | 3 | #7688 |

C1 is reached before acorn's first `parse` call: **with every compile wall fixed, M1 still stops in module init
until #7692 lands.** C2 and C3 are on the first lines of the tokenizer.

Passing already (each executed, zero imports): constructor functions with `this`; prototype methods assigned as
`pp.m = function…`; statics on a function (`Parser.parse = …`); `Object.create(proto)`;
`Object.defineProperties` with a getter; `switch`; labelled `continue`; `for-in`; `throw new SyntaxError` with
`try/catch` and `instanceof`; `fn.call`; string concatenation with numbers; bit flags; a top-level numeric array
read by index; a mixed-type ternary and `charCodeAt` on `this.input`.

More run-time stops will sit behind C1–C3. They are found only by running; the child that removes a stop records
the next one here.

### D. Compile time — A1 prefixes

Peeled script, wall time of one compile, 8 GB heap limit, 4 cores:

| top-level statements | lines | functions emitted | seconds |
| ---: | ---: | ---: | ---: |
| 60 | 669 | 40 | 27 |
| 120 | 1,610 | 99 | 51 |
| 200 | 3,096 | 188 | 107 |
| 300 | 4,337 | 272 | 326 |
| 420 (all) | 6,250 | — | not finished: stopped at 1,500 s (3.8 GB resident); an earlier run was stopped at 660 s |

Seconds per function: 0.68, 0.52, 0.57, 1.20. **The whole script has not compiled once on this head**, so M1's
criterion 1 cannot be measured yet without #7695 or a longer run. The growth is faster than linear from 200 statements on. #7380
targets "linear in program size" for the preparation proofs; no issue has measured a program of this size. Every
child's measure-fix-measure loop pays this cost, so #7695 is worth starting early.

### Other lanes on acorn (coordination PR #7526, 2026-12-02)

- Module storage one initializer kind per PR: #7715 (array, string), a local object-literal follow-up. #7685
  makes these the general case; the two lanes agree in #7526 before either continues.
- #7369 native RegExp provider: R1 (create, `test`, `lastIndex`) removes A3; R2 (`exec`) is that lane's and waits
  for #7694 (see Children).
- A patch for A5 and `Object.hasOwn`; a typed driver that compares the AST structurally (the M2 driver shape).

## Implementation Plan

Order for M1:

1. **#7695 and the compile walls, in parallel** (#7689, #7686, #7687, #7688, #7690, #7691, #7697). #7695 is on
   the critical path: until the whole script compiles, criterion 1 cannot be measured and every child's
   before/after census is a prefix.
2. **#7692, then #7693 / #7700 and #7694**: the order execution meets them. #7692 is met in module init, before
   any parsing.
3. **#7369 R2 `exec`** once #7694's arrays are on main.
4. **#7696** now: every lane measures with one tool and one option set. Its census supersedes the lead census
   and this lane's uncommitted probes; a later re-plan cites only its output.
5. **M2:** #7685 after M1.

The target structure this umbrella commits these children to (each child's own plan refines it):

### #7692 — computed keys on ordinary objects (C1, B4)

- **Module:** the keyed member operations of the dynamic object runtime under `src/ir/program/`, next to the
  member read and write that #7579 added. The from-ast element-store arm only routes to it.
- **Design:** `o[k]` and `o[k] = v` with a run-time string key are ordinary Get and Set over the receiver's
  chain. Today a key the chain lacks aborts, because it "may name a built-in member the realm did not hold". The
  answer becomes exact: a miss is a miss (read → `undefined`, write → own property); only a key that *equals the
  name of an unheld built-in member* aborts, at that comparison.
- **Reuses / removes:** the own-property table and chain walk of the literal-key operations. Removes the
  "element store on externref" refusal in from-ast instead of special-casing it.
- **Quality criterion:** literal-key and computed-key operations share one Get and one Set; no second property
  table; from-ast gets shorter.
- **Acceptance:** the probes `d[k] = v` on `{}`, `getOptions` (`for-in` + `options[opt] = …`),
  `words(s)` (`o[a[i]] = true`) and `Object.create(null)` as a dictionary execute; the peeled prefix runs past
  `kw(…)`; the next stop is recorded in table C.

### #7693 — strings as dynamic values (C2)

- **Module:** the string arm of the dynamic member read and method call under `src/ir/program/`; the realm's
  `String.prototype`.
- **Design:** a member read on a string primitive answers `length` and integer indices from the string itself and
  everything else from `String.prototype`; a method call dispatches to the native string routine the typed path
  already has (`charCodeAt` works today through that route).
- **Reuses:** the native string routines and the dispatcher that reaches `charCodeAt`.
- **Quality criterion:** one table from method name to native routine, shared by the typed and the dynamic call;
  adding a method is one row, not a lowering arm.
- **Acceptance:** one executed case per method acorn uses (`slice`, `indexOf`, `lastIndexOf`, `charAt`,
  `charCodeAt`, `substr`, `split`, `replace`), plus `length` and `s[i]`.

### #7694 — arrays as dynamic values (C3)

- **Module:** as #7693, for the array receiver. [#7716](https://github.com/loopdive/js2/pull/7716) (open) lowers
  `join` and is the same dispatcher.
- **Design / reuse:** the native array routines behind the same name table; `push` and `pop` first (58 sites),
  then whatever the census shows next.
- **Quality criterion:** #7693 and #7694 share the receiver dispatch.
- **Acceptance:** `push`, `pop` and an array of object literals read back through `a[a.length - 1].t` execute.

### #7695 — compile time (D)

- **First a measurement, not a fix:** a CPU profile of the 300-statement prefix and of the whole peeled script,
  attributed to phases (preparation, lowering, legalization, proofs, emission), recorded in the child.
- **Then:** remove the super-linear term the profile names (#7354 Perf notes "one O(module) audit per function
  body"). No time budget is promised before the profile.
- **Quality criterion:** the fix removes repeated work; it adds no cache keyed on mutable state.
- **Acceptance:** the whole script compiles in a recorded time on a 16 GB box, and seconds per function at 420
  statements are within 1.5× of the value at 120.

### #7696 — the M1 driver generator and the wall census as committed tools

- **Module:** `tests/dogfood/acorn-prepared-driver.mjs` (script form, driver generation; no compiler import) and
  `tests/dogfood/acorn-prepared-walls.mjs` (census and CLI). No compiler change.
- **Does:** builds the script form from `setupAcorn()`; generates the driver from the oracle AST as M1 defines
  it; compiles; prints the program-level refusal, or the abort bodies grouped by refusal, then runs and prints
  how the run ended, bisecting to the failing check. `--peel <name>` applies a named rewrite to a copy, so the
  walls behind a stop stay measurable; `--json`.
- **Reuses:** `setupAcorn`, the corpus and option choice of `acorn-corpus.mjs`, the value rules of `ast-diff.mjs`,
  the child-process heap handling of `acorn-standalone-compile.mjs` (extended, not copied),
  `requiredPreparedFailure`, `requiredPreparedAbortBodies`, `requiredPreparedAbortSites`.
- **Quality criterion:** the rewrites are one table (name → node rewrite) applied by one function; one exported
  option constant for every compile; no per-wall branch in the launcher.
- **Acceptance:** reproduces tables A–D on the head it lands on and from then on replaces them as the source of
  this issue's numbers; then carries M1's acceptance.

### #7697 — `parseInt`, `parseFloat`, `BigInt` (B7)

Slices of #7350 (built-in globals as values), not a new mechanism: each is one row in the realm's global table
and callable through the existing built-in call. No identifier is special-cased in from-ast.
**Acceptance:** `parseInt(s, 16) + parseFloat("1.5")` executes; `typeof BigInt` answers what the realm has.

## Acceptance criteria

- M1 as defined above; then M2 on the unmodified file.
- No child lands with a changed test262 verdict on the current edition; JS-host output stays byte-identical.
- Every child's PR records the census before and after, with head and date.

## Not in scope

The JS-host lane; the legacy AST path; exporting dynamic values out of the binary; acorn's run-time speed.

## Status check 2026-12-25 (#9516)

Back to `ready`: no open PR and no commit since 2026-12-02. The open points above are unchanged.
