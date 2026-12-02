---
id: 7688
title: "Prepared path: `new` on any callee value, and script vars named like a lib global"
status: done
created: 2026-12-02
updated: 2026-12-02
completed: 2026-12-02
priority: high
feasibility: easy
reasoning_effort: high
horizon: s
sprint: current
goal: ir-full-coverage
parent: 7684
related: [7684, 7354, 7287]
---

# `new` of ES5 constructor functions in acorn (Prepared, standalone)

## Problem (measured)

Lead census of acorn 8.16.0 in script form (origin/main e773924b8e + #7686, 2026-12-02) shows six
`unknown-class-construction` bodies. Reproduced one by one on origin/main d93a7ae7 (2026-12-02) through
`src/test262/test262-prepared-entry.ts`:

| acorn lines | source | refusal | real cause |
| --- | --- | --- | --- |
| 3881, 3885, 3911 | `new Node(this, pos, loc)` in a closure | `unknown class "Node"` | `var Node` shares its name with lib.dom's `declare var Node`. The checker merges both into one symbol whose `valueDeclaration` is the lib one, and the Prepared module-binding resolver looked up only that declaration. Any read of the name from a function failed, not only `new` (`return Node` gave `identifier "Node" is not in scope`). Renamed to `Nod`, the same program ran. |
| 671, 675, 681 | `new this(options, input)` in `Parser.parse` / `parseExpressionAt` / `tokenizer` | `only direct constructor names supported in slice 4` | `lowerNewExpression` refused every callee that is not an identifier before reaching `dyn.construct`. |

`Node` is the only top-level acorn name that merges with a lib declaration (checked with the TS checker over
all top-level `var` and function names), and `new this(...)` ×3 are the only non-identifier callees.

Already working, so not part of this change (same probes): `new F(...)` from a function or closure for a
function declaration or a `var F = function F(){}`; methods assigned on `F.prototype` and through an alias
`var pp = F.prototype`; `Object.defineProperties(F.prototype, accessors)`; the object-return rule; `instanceof`.

## Implementation Plan

Two independent causes, each fixed where the decision is made. No new module, no new function.

1. **Module-binding resolution** — `src/ir/program-source-units.ts`, `resolveBinding`. Ask the ordinary
   pipeline's `bindingDeclarationCandidates` (`src/ir/module-bindings.ts`, now exported) for the declarations
   of the name instead of reading the symbol's value declaration alone, and take the first that has a home in
   `globalByDeclaration`. That helper already holds both halves of "a script var named like a lib global": the
   merged symbol (`var Node`) and #7287's unmerged one (`var print`, `var name`: lib declares a function or a
   const, so the checker binds the use to lib alone). An imported name keeps its alias-resolved value
   declaration, as before: the helper does not follow an import alias.
2. **Callee of `new`** — `src/ir/from-ast.ts`, `lowerNewExpression`. On the lane that creates function
   objects (`functionObjects.createsFunctionObjects`, supplied only by the Prepared lane's
   `source-dynamic-contracts.ts`), a callee that is not an identifier is an expression value: route it to the
   existing `functionObjects.lowerDynamicConstruct`, which evaluates the callee, then the arguments, then
   emits `dyn.construct` (IsConstructor TypeError, prototype link, object-return rule in
   `src/ir/program/dynamic-function-operations.ts`). `lowerDynamicConstruct` now boxes a concrete callee with
   `concreteIntoDynamic`, as its sibling `lowerDynamicInstanceOf` boxes its operands, so a function
   expression (`new function(){…}`) constructs and a number throws the TypeError. A spread argument keeps its
   refusal. Other lanes keep the slice-4 refusal, so ordinary-pipeline and JS-environment output is unchanged.

Code-quality acceptance: no new function, no new file, one `dyn.construct` producer for every callee shape,
one authority for the declarations of a lib-named script var; `from-ast.ts` does not grow; no budget grant.

Out of scope, seen while probing (reported to the lead):

- A **function declaration** named like a lib global (`function Node(){}` read from a closure) still aborts:
  its home is a function value, not a script var, and the checker reports a duplicate identifier. Not in acorn.
  Pinned by a test.
- The checker still **types** such a name as lib declares it, so a position typed from the checker refuses or
  aborts: a declaration's return (`var Node = 5; function f(){ return Node; }`: "no Prepared result
  contract"), a computed write (`Node = Node + 1`: "a dynamic value flows into … without a conversion"), a
  string operand (`var status = 's'; … status + '!'`: "dyn.string_carrier has no Prepared intrinsic"). Not in
  acorn.
- Callees that still refuse or abort, none with a wrong answer: `new new.target()` (MetaProperty is not
  lowered), `new (Map)()` / `new (RegExp)(…)` (a parenthesized built-in name does not take the name's
  routes), `new g.A()` where `g.A` is a built-in the realm holds.
- `this.input.length` on a dynamic string aborts at run time ("member read 'length' of a string needs its own
  length and index properties"). This is the next wall for `new Parser(options, input).parse()`; not a
  construction wall.
- `new this()` in a plain function called without a receiver: the existing `'this' reference outside an
  instance method body` refusal.

## Acceptance

- `new Node(...)` from a function and from a closure runs for `var Node = function Node(){}`; reads and
  writes of such a var from functions agree with node.
- `new this(...)`, `new a.b()`, `new this.C()`, `new t[0]()`, `new (f())()`, `new (c ? A : B)()`,
  `new a.b.c(x)` agree with node, including the TypeError for a non-function member after the arguments ran.
- The acorn driver shape (`Parser.parse = function(input, options){ return new this(options, input).parse() }`
  building `new Node(this, pos)`) agrees with node.
- `check:prepared-bytes` and the ordinary byte corpus are identical to base.
- One existing expectation moves because the refusal is gone: the "member callee" row of
  `tests/issue-7354-c2-constructors.test.ts` now runs (covered in the new test file instead).
- `tests/issue-7487-prepared-literal-function.test.ts` is **not** edited: 11 of its tests already fail on
  origin/main d93a7ae7 (measured 2026-12-02 in a clean checkout; expectations of another lane), and the
  pre-push hook runs every changed test file whole. Two more of its expectations move with this change, both
  from a refusal to the right answer (checked against node): `new (Function("this.a = 1"))()` constructs, and
  `var Function = function(){…}; Function("return 1")` calls the script var. They need updating with the
  other 11 by that file's owner.

## Result

Measured 2026-12-02 on this branch (base origin/main d93a7ae7), per-wall repros through the Prepared entry:
the shapes of all six acorn sites compile and run with node's answer
(`tests/issue-7688-prepared-construct-callees.test.ts`). A whole-acorn census after the change was not run
here: the compile stops at the first refusal of another lane.

Evidence, all run 2026-12-02 on this branch against origin/main d93a7ae7:

- `npm run check:prepared-bytes` (804 proving programs): output identical to base.
- `scripts/byte-diff-corpus.mts --corpus sample` (ordinary pipeline, default and wasi): IDENTICAL, 0 of 2731
  rows differ, 2226 identical binaries.
- Source gates (LOC against HEAD and against origin/main, function budget, coercion sites, oracle ratchet,
  dead exports, compiler boundaries, typecheck): pass. `src/ir/from-ast.ts` shrinks by 4 lines.
- Tests: the new file (9) and `tests/issue-7354-c2-constructors.test.ts` (19) pass. Seven other Prepared test
  files that declare a lib-named script var were run (437 tests): 4 fail, and the same 4 fail on base.
- `tests/issue-7487-prepared-literal-function.test.ts`: 11 fail on base, 13 on this branch (the two moved
  expectations above).

Adversarial review (fresh context, given the diff and the plan): first verdict "quality goal not met, no
wrong-answer bug found". Findings and what was done:

1. The resolver copied the declaration-candidates idiom and fixed only the merged half of the lib-name
   problem. Fixed: it now calls `bindingDeclarationCandidates`, which also resolves `var print` / `var name`.
2. `lowerDynamicConstruct` did not box its callee as its sibling does, so `new function(){…}` refused.
   Fixed with `concreteIntoDynamic`; rows added.
3. Evidence missing from this section. Added above.
4. Comments (a moved comment describing code further down, an incomplete doc edit, a history comment in a
   test). Fixed.
5. Test gaps (callee read before arguments, comma and parenthesized callees). Rows added. Not added: a test
   that other lanes keep the slice-4 refusal; the byte-identical ordinary corpus stands for it.
