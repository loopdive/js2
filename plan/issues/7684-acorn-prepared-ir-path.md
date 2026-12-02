---
id: 7684
title: "Compile acorn with the IR path only (Prepared whole-program path, standalone)"
status: in-progress
sprint: current
created: 2026-12-02
updated: 2026-12-02
priority: high
horizon: xl
feasibility: hard
reasoning_effort: high
task_type: implementation
area: ir, compiler
goal: ir-full-coverage
depends_on: [7369]
related: [7354, 7349, 7350, 7352, 7369, 7380, 7609, 7681, 1710, 1712]
assignee: "ttraenkler/a1"
---

# #7684 — acorn through the Prepared path (umbrella)

This issue only lists children and holds the wall map. Code lands in the children.

## Goal

The unmodified pinned acorn 8.16.0 (`tests/dogfood/fixtures/acorn-8.16.0.tgz`, entry `package/dist/acorn.mjs`,
6,266 lines) compiles through `compile` / `compileMulti` of `src/test262/test262-prepared-entry.ts` with
`wholeProgram: { kind: "prepared-program-required", version: 1 }`, `target: "standalone"`:

1. the compile succeeds and reports **no abort body** (a function whose body the path could not lower and
   replaced with a run-time abort) in a function that parsing reaches;
2. the binary has zero imports and parses real input; the AST agrees with node-acorn on the
   `tests/dogfood/corpus` files.

## Wall map

Measured 2026-12-02 on `origin/main` `e773924b8e`, Node 22.23.5, 4 cores. All numbers below come from local runs
of the Prepared entry with `{ fileName: "acorn.js", target: "standalone", skipSemanticDiagnostics: true,
allowJs: true }`. Static counts come from a TypeScript-AST census of the pinned file.

### How the map was made

The path stops at its first program-level refusal, and reports refusals inside function expressions as abort
bodies (`requiredPreparedAbortBodies`) and type-dependent run-time aborts as abort sites
(`requiredPreparedAbortSites`). Three probes, none committed:

- **Peeling.** After each program-level refusal, every site of that construct in a *copy* of acorn was rewritten
  to something the path accepts (for example each RegExp literal to `(void 0)`), and the compile was repeated.
  The site count of the rewrite is the size of the wall. The peeled copy is a measuring device only: it is not
  acorn and nothing is claimed for it.
- **Prefixes.** The peeled copy cut after N top-level statements, to get abort bodies and timings while the full
  compile was too slow.
- **Micro-probes.** One mechanism per 3–10 line program (each with a function value, as acorn has), compiled and
  executed with no imports.

Child S0 turns these into a committed tool, so that "the next wall moves" is a number, not a claim.

### A. Program-level stops (the compile fails)

In the order the unmodified module meets them. "Sites" is the static count in acorn.

| # | Refusal on main | Construct | Sites | Covered by |
| --- | --- | --- | ---: | --- |
| A1 | `type-resolution-unsupported: module binding astralIdentifierCodes has no exact typed storage: not-direct` | a top-level `var` of an ES module that does not hold a number or boolean | 77 of 100 declarators, 13 initializer kinds (object literal 16, member read 13, function expression 11, string 9, `+` 7, RegExp literal 6, array 4, `new RegExp` 3, identifier 3, `\|\|` 2, call 1, plus 2 numeric expressions) | [#7715](https://github.com/loopdive/js2/pull/7715) (open) admits array and string literals: 13 of 77. A local follow-up of that lane admits object literals. No issue. **Child S1** |
| A2 | `presentation-unsupported: source unit, export ABI and actual function-space export must join exactly` (export list), `…complete synchronous numeric or Boolean function declarations are required` (`export function` of an untyped function) | exporting, or importing from another source, a binding that is not a typed numeric function | 1 export list, 22 names | refusal pinned in #7354 P; #7188 counts it; no issue lifts it. **Child S2** |
| A3 | `regexp-constructor-unsupported: RegExp literal has no provider` | RegExp literal | 15 (6 top-level) | #7369 (in progress) |
| A4 | `unknown-class-construction: unknown class "RegExp"` | `new RegExp(…)` | 5 (3 top-level) | #7369 |
| A5 | `logical-value-unsupported: operator '\|\|' right operand of closure(dynamic,dynamic)->dynamic has no dynamic carrier` | `Object.hasOwn \|\| function…`, `Array.isArray \|\| function…` | 2 | a patch in another lane (coordination PR, 2026-12-02 21:49); no issue. **Child S4** owns the rule |
| A6 | `operand-coercion-unsupported: proven dynamic binding 'hasOwn' initializer has no supported carrier` | `var f = (function…)`: a parenthesised function expression as initializer (unparenthesised compiles) | 4 | no issue. **Child S4** |
| A7 | `body-shape-rejected: identifier "Symbol" is not in scope` | `if (typeof Symbol !== "undefined") pp[Symbol.iterator] = …` | 1 statement, 2 names | seen by another lane; no issue. **Child S8** |

A1 is the only stop the *Script* form of the same text does not have: with the export list removed, the file goes
straight to A3. A script `var` already gets an IR-owned home (`irOwnedScriptVarHome`,
`src/ir/module-binding-script-var-home.ts`); an ES-module `var` is excluded there by one condition.

After A1–A7 are peeled the program-level stops end: the compile reaches emission.

### B. Abort bodies (the compile succeeds, the function traps when called)

Peeled copy, first 300 of 420 top-level statements (4,337 lines): 272 functions emitted, **32 abort bodies**
(326 s). 4 of the 32 are artefacts of the probe (3 × a constructor declared after the cut, 1 × `.test` on a peeled
RegExp) and are left out below.

| # | Refusal | Bodies | Example | Covered by |
| --- | --- | ---: | --- | --- |
| B1 | `ternary branches have different types (string vs dynamic)`, `(f64 vs dynamic)`, `(dynamic vs dynamic<tag:0>)` … | 14 | `pp$8.parseTopLevel`, `pp$8.parseIfStatement` | #7354 notes the refusal; no issue. **Child S4** |
| B2 | `assignment to "cur" (f64) got dynamic`, `(i32) got dynamic`, `(dynamic) got externref`, `compound assign RHS has no numeric carrier`, `local … bound as an unboxed f64` | 7 | `getLineInfo`, `isInAstralSet` | no issue. **Child S4** |
| B3 | `only direct constructor names supported in slice 4` | 3 | `Parser.parse`: `new this(options, input)` | no issue. **Child S9** |
| B4 | `element store on externref not in IR scope` | 2 | `getOptions`: `options[opt] = …` | **Child S5** |
| B5 | `arguments object beyond arguments.length` | 1 | `Parser.extend` | #7681 (in progress); not on the parse path |
| B6 | `identifier "toString" is not in scope` | 1 | `isArray` fallback: a script `var toString` read in a closure | probe-only (Script form); recheck under S1 |

Micro-probes add, not yet visible in the prefix: `direct call to "parseInt" has no exact AST-site plan` (3 +
1 `parseFloat` site) and `identifier "BigInt" is not in scope` (2 sites). **Child S8.**

B1 and B2 are one mechanism (a value whose static carrier differs between the paths that reach it) and are
21 of the 28 real abort bodies.

### C. Run-time aborts (the function is lowered, one arm of a dynamic operation ends the program)

The 300-statement prefix has 3,993 abort sites in 224 functions. Most are arms acorn never takes (for example
1,560 × "`Object.prototype.valueOf` of a primitive whose wrapper the realm does not hold"), so the count is not a
measure. What counts is what executes; that is found by running:

| # | What ends the run | Micro-probe | Uses in acorn | Covered by |
| --- | --- | --- | ---: | --- |
| C1 | first trap of the peeled prefix, in module init: `keywords[name] = new TokenType(…)` — "a computed string key the receiver's chain lacks: it may name a built-in member the realm did not hold" | `d[k] = v` on `{}` with a run-time string key traps; a literal-keyed read `types[k]` passes | 21 computed-key writes | #7579 did computed keys for the held members; **Child S5** |
| C2 | `s.length` of a dynamic string — "needs its own length and index properties"; `s.slice(…)`, `s.indexOf(…)`, `s[i]` trap; `s.charCodeAt(i)` and `String.fromCharCode` pass | 4 probes | `.length` 78 (strings and arrays), `.slice` 39, `.indexOf` 21, `.charAt` 6, `.replace` 6 | **Child S6** |
| C3 | `a.push(x)`, `a.pop()` on an array literal trap in the dynamic method call; `a[0] = x`, `a.length` pass | 2 probes | `.push` 45, `.pop` 13 | **Child S7** |
| C4 | `new this(…)` (B3) | 1 probe | 3 | **Child S9** |

Passing already (each executed, zero imports): constructor functions with `this`, prototype methods assigned as
`pp.m = function…`, statics on a function (`Parser.parse = …`), `Object.create(proto)`,
`Object.defineProperties` with getters, `switch`, labelled `continue`, `for-in`, `throw new SyntaxError` with
`try/catch` and `instanceof`, `fn.call`, string concatenation with numbers, bit flags, a module-level numeric
array read by index.

More run-time walls will appear behind C1–C3; they can only be found by executing. Each child's acceptance
re-runs the census and records the next one here.

### D. Compile time

Peeled copy, wall time of one compile, 8 GB heap limit:

| top-level statements | lines | functions emitted | seconds |
| ---: | ---: | ---: | ---: |
| 60 | 669 | 40 | 27 |
| 120 | 1,610 | 99 | 51 |
| 200 | 3,096 | 188 | 107 |
| 300 | 4,337 | 272 | 326 |
| 420 (all) | 6,250 | FULL_FUNCS | FULL_SECONDS |

The growth is faster than linear from 200 statements on. #7380 targets "linear in program size" for the
preparation proofs; nothing has measured a program of this size. **Child S10.**

### What other lanes are doing on acorn (coordination PR #7526, 2026-12-02)

- Module storage, one initializer kind per PR: #7715 (array, string), a local object-literal follow-up, then
  RegExp storage. **S1 replaces this series with one rule; agree in #7526 before either side continues.**
- #7369 native RegExp provider (A3, A4).
- A patch for A5 and for `Object.hasOwn`; A7 seen.
- A typed driver that compares the AST structurally and returns 1/0 (the shape S2 and S11 need).

## Implementation Plan

Ordered: the measuring tool, then the mechanisms many sites need in the order the compile meets them, then the
narrow ones. S1–S3 gate everything (program-level stops). S4–S7 are independent of each other once S1 is in.
Each child states its own `## Implementation Plan` before code; what follows is the target structure the
umbrella commits each child to.

Child ids are not allocated yet: `claim-issue.mjs --allocate` could not scan open PRs from this session
(its scan uses a GraphQL call this environment refuses) and reserves nothing in that state. The lead allocates
the ids; the sections below become the children's files unchanged.

### S0 — wall census as a committed tool

- **Module:** `tests/dogfood/acorn-prepared-walls.mjs` (next to `acorn-probe.mjs`), launched through the existing
  `tests/dogfood/run-dogfood-script.ts`. No compiler change.
- **Does:** compiles the pinned module through the Prepared entry; prints the program-level refusal, or the abort
  bodies grouped by refusal and the first run-time abort of a driver call; `--peel <name>` applies the named
  rewrites of this issue to a copy so the walls behind a stop stay measurable; `--json` for the record.
- **Reuses:** `setupAcorn`, `requiredPreparedFailure`, `requiredPreparedAbortBodies`,
  `requiredPreparedAbortSites`. No second option set: the options come from one exported constant that S11 uses too.
- **Quality criterion:** the rewrites are a table (name → AST predicate → replacement), one function applies them;
  no per-wall branches in the driver.
- **Acceptance:** reproduces tables A, B and D of this issue on the head it lands on.

### S1 — an ES-module `var` gets the IR-owned home (A1; 77 declarators)

- **Module:** `src/ir/module-binding-script-var-home.ts` (`irOwnedScriptVarHome`) and its two callers'
  conditions in `src/ir/module-bindings.ts` (`directTopLevelDeclaration`, `scriptVarHomeOf`).
- **Design:** the home rule that scripts have — `typed` when the reads follow a numeric or boolean initializer,
  otherwise `dynamic`, holding `undefined` until the initializer runs — applies to a private top-level `var` of
  an ES module. A module `var` is simpler than a script one: it is no property of the global object, so the
  realm-property half of the script rule does not apply. What the binding holds is decided at its stores, as for
  scripts; the home does not look at the initializer's syntax.
- **Reuses / removes:** reuses the script home and its reads proof. Removes the per-initializer admissions
  (array and string provenance of #7715, the object follow-up): after S1 they are the general case. Exported
  bindings stay refused here and are S2's.
- **Quality criterion:** no list of initializer kinds anywhere in the storage decision; one predicate says
  "IR-owned `var`" for both goals; `module-bindings.ts` (2,988 lines) does not grow.
- **Acceptance:** the micro-probes `module-var-{array,string,object,undefined,fn,new}-used` compile and execute;
  unmodified acorn moves from A1 to A2 or A3; the Script and numeric-module controls emit identical bytes.

### S2 — a dynamic binding crosses a module boundary (A2; 22 exported names)

- **Module:** the export join of the Prepared presentation (`src/compiler/ir-program-presentation.ts` and the
  export ABI rows it reads); import resolution in `src/ir/module-bindings.ts`.
- **Design:** inside one Prepared program an exported binding is an ordinary binding with a second name: an
  importer in the same program reads the exporter's home (S1) or calls its unit directly. No dynamic value has
  to cross the Wasm boundary: the program's Wasm exports stay the typed numeric functions the ABI has today.
  Exporting a dynamic function *from the binary* is not needed for acorn and stays refused.
- **Reuses:** the typed cross-module call that works today (`driver-imports-number-fn-ts` probe: `run() = 2`),
  S1's home.
- **Quality criterion:** one resolution path for "a binding of another source of this program", used by imports
  of functions and of variables alike; the Wasm-export refusal keeps its one site.
- **Acceptance:** a two-file program (`lib.js` exporting an untyped function and a constructor, `main.ts`
  exporting `run(): number`) compiles and returns the right number with zero imports; unmodified acorn plus a
  driver moves past A2.

### S3 — RegExp (A3, A4; 20 creation sites, `.test` 33, `.exec` 10, `.replace` 6)

Existing #7369. This umbrella adds only the acceptance: acorn's 20 creation sites compile, and the census
shows no RegExp refusal. `exec` (R2 there, parked) is on acorn's tokenizer path and is needed for goal 2.

### S4 — one join rule for values of different carriers (B1, B2, A5, A6; 21 of 28 abort bodies)

- **Module:** `src/ir/from-ast.ts` is where the refusals are raised (ternary at ~L13953; the local-assignment and
  compound-assignment arms), but the rule belongs in its own module under `src/ir/` (from-ast is over 14,000
  lines and must not grow).
- **Design:** a single function answers "the carrier of a value that may come from carriers X and Y": equal →
  that carrier; otherwise `dynamic`, with the existing boxing of each side. The ternary, `||` / `&&` (including a
  closure operand, A5), a local assigned a value of another carrier (the local's carrier is the join over all its
  stores, decided before the body is lowered), and compound assignment all ask it. A parenthesised expression is
  transparent to every carrier question (A6).
- **Reuses / removes:** the dynamic boxing the `||` arm already has for non-closure operands (#7354 L0a); removes
  the per-operator "different types" refusals and the pairwise special cases next to them.
- **Quality criterion:** one join function with one test table; each operator arm calls it and holds no carrier
  comparison of its own; net line count of `from-ast.ts` goes down.
- **Acceptance:** the 21 bodies of B1 and B2 are lowered (census); `ternary-mixed` and `local-retype` probes
  execute; no test262 verdict changes on the current edition.

### S5 — computed keys on ordinary objects (C1, B4; 21 computed writes; first startup trap)

- **Module:** the keyed member operations of the dynamic object runtime (`src/ir/program/`, next to the member
  read and write that #7579 added).
- **Design:** `o[k]` and `o[k] = v` with a run-time string key resolve by ordinary Get and Set over the
  receiver's chain. The abort "the chain lacks the key: it may name a built-in member the realm did not hold"
  goes away by making the answer exact: a key the chain lacks is a miss (read → `undefined`, write → own
  property), and the built-in members a program can reach by a computed key are held (or the read of an unheld
  one aborts at *that* member, not at every miss).
- **Reuses:** the own-property table and chain walk of the literal-key operations; the element-store arm for
  arrays.
- **Quality criterion:** literal-key and computed-key operations share one Get and one Set; the "externref"
  element-store refusal in from-ast is deleted, not special-cased.
- **Acceptance:** `dict-write-empty`, `options-loop`, `str-split-loop`, `object-create-null-dict` probes execute;
  the peeled prefix runs past `kw(…)` in module init.

### S6 — strings as dynamic values: `length`, index, `String.prototype` methods (C2)

- **Module:** the string member arm of the dynamic member read and method call (`src/ir/program/`), the realm's
  `String.prototype`.
- **Design:** a member read on a string primitive answers `length` and integer indices from the string itself and
  everything else from `String.prototype`; a method call on a string dispatches to the native string routines the
  typed string path already has (`charCodeAt` works today through that route).
- **Reuses:** the native string routines; the method-call dispatcher that reaches `charCodeAt`.
- **Quality criterion:** one table from method name to native routine, shared by the typed and the dynamic call;
  no per-method lowering arm.
- **Acceptance:** `len-only`, `slice-only`, `str-slice-indexOf`, `str-index` probes execute; the methods acorn
  uses (`slice`, `indexOf`, `lastIndexOf`, `charAt`, `charCodeAt`, `substr`, `split`, `replace`) are each covered
  by one executed case.

### S7 — arrays as dynamic values: `Array.prototype` methods (C3)

- **Module:** as S6, for the array receiver. #7716 (open) lowers `join`; this is the same dispatcher.
- **Design / reuse:** the native array routines behind one name table; `push` and `pop` first (58 sites), then
  what the census shows (`map` 1, `indexOf`, `slice` on arrays).
- **Quality criterion:** S6 and S7 share the receiver dispatch; adding a method is one table row.
- **Acceptance:** `push-only`, `array-push-pop`, `array-of-objects` probes execute.

### S8 — the built-in globals acorn names (A7, `parseInt` 3, `parseFloat` 1, `BigInt` 2)

Slices of #7350 (built-in globals as values), not a new mechanism: `typeof Symbol` and `Symbol.iterator` as a
property key; `parseInt` / `parseFloat` as callable values; `typeof BigInt` answering `"undefined"` is a valid
first step for acorn (it guards the use) only if the realm really has no `BigInt`, otherwise the value.
- **Quality criterion:** each is one row in the realm's global table; no identifier is special-cased in from-ast.
- **Acceptance:** acorn moves past A7 unpeeled; the `parseInt-parseFloat` and `bigint-guard` probes execute.

### S9 — `new` on a callee that is not a plain name (B3; 3 bodies)

- **Module:** the construct arm in `src/ir/from-ast.ts` (~L8256) and the dynamic construct operation it should
  call.
- **Design:** `new <expr>(…)` evaluates the callee as a value and uses the dynamic construct that
  `new F(…)` on a function value already uses; the direct-name case stays the static fast path of the same arm.
- **Quality criterion:** one construct arm; the "slice 4" refusal is deleted.
- **Acceptance:** the `new-this` probe executes; `Parser.parse` is lowered.

### S10 — compile time on a 6,000-line program (D)

- **First step is a measurement, not a fix:** a CPU profile of the 300-statement prefix and of the full peeled
  copy, attributed to phases (preparation, lowering, legalization, proofs, emission), recorded in the child.
- **Then:** remove the super-linear term the profile names (#7354 Perf records "one O(module) audit per function
  body"; #7380 is the standing work on the proofs). No budget is promised before the profile.
- **Quality criterion:** the fix removes repeated work; it adds no cache keyed on mutable state.
- **Acceptance:** the full acorn compile finishes in a recorded time on a 16 GB box, and time per function is
  flat between the 200-statement and the full program (within 1.5×).

### S11 — acceptance: the dogfood corpus on the Prepared path

- **Module:** `tests/dogfood/acorn-harness.mjs` gains a Prepared mode beside its existing one; a typed driver
  source that imports `parse`, parses a corpus file embedded as a string, and returns a structural comparison
  result as a number (no AST crosses the Wasm boundary).
- **Reuses:** `acorn-corpus.mjs`, `ast-diff.mjs` for the node-side oracle, S0's option constant.
- **Quality criterion:** one harness with a mode flag, not a copy.
- **Acceptance:** goals 1 and 2 of this issue.

## Acceptance criteria

- Goals 1 and 2 above, on unmodified pinned acorn.
- No child lands with a regression of a test262 verdict on the current edition, and JS-host output stays
  byte-identical.
- Every child's PR records the census before and after (S0), with head and date.

## Not in scope

The JS-host lane; the legacy AST path; exporting dynamic values out of the binary; acorn's performance.
