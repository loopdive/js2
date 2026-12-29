---
id: 10400
title: "Keep instance layouts for plain class expressions bound at the top level"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
task_type: performance
area: ir
goal: performance
related: [9165, 10182, 10244]
---

## Problem

On 2026-12-28 at fd71c6b87d49a3 the standalone-dynamic npm driver for
magic-string 1.5.3 built a 418,068-byte O4 module. The object analysis
found a layout for the editor but gave it no struct. An unknown binding
pattern in a `for-of` in the unused `Bundle.toMagicString` method ruled out
every layout. Ignoring just that pattern in a diagnostic build left the
module byte-identical. The editor itself uses `var C = class C { … }`,
whose constructor the direct-call check also excluded.

## Implementation Plan

- In `src/ir/classes/general-uses.ts`, share the reachability test for
  `with` with unresolved binding patterns. Ignore an unresolved pattern only
  in an unused ordinary method of a single unconstructed class that stays
  in the program. The analysis missed a constructor used as a RegExp
  species by `split`, so an unreached constructor must still count.
- In `src/ir/classes/sealed-callables.ts`, extend only the direct-call
  eligibility test for plain class expressions initialized once at the top
  level by `const` or a single store to `var`. Keep `let` and resource
  declarations general. Reuse the binding checks and keep the existing
  checks for captures, receiver, arguments and constructor effects. Leave
  `isTopLevelClass` and the handling of class declarations unchanged.
- Share the proof in `src/ir/classes/local-classes.ts`. Check the class
  binding and its imported names against the cached identifier index.
  Index imports once per program, including imports from the defining
  module itself. An external use rules out ignoring its methods.
  For direct construction, admit only uses that keep the constructor
  local. Follow one parameter of an immediately invoked arrow if that
  parameter serves only as the target of `new`. Keep scripts, dynamic
  scope, resource declarations and observable constructors general.
- In `src/ir/analysis/object-flow/built-ins/objects-and-functions.ts`,
  choose the result cell for each bound call or construction where the
  wrapper is created. Reuse the recursion guard in `runs.ts`. Two calls
  to the same binding helper had shared the guard at invocation, losing
  the inner constructor. Test recursive binding as well as distinct calls.
  When a binding loop prepends an argument to its own result, merge
  arguments past the positions already tracked on reentry into the
  existing unknown-length tail, even on later calls through another
  root. Mark the target of an actual bound construction with the
  existing `Machine.list` guard on every step through a chain of wrappers.
- Test the chosen layouts and direct calls alongside Node's answers using
  `tests/helpers/sealed-programs.ts`. Check live destructuring, exports,
  writes, local classes, class names, computed members, initializers and
  private members. Keep one eligibility check per concern and no second
  walk of the program or change to the package or driver.
- Compare the unchanged standalone-dynamic driver before and after in one
  process, checking results, thread CPU, wall time and module size.

## Results

The reachability check ignores an unknown pattern only in the body of an
unused ordinary method whose class is a single value with no outside use.
The constructor, parameters, field initializers and static blocks keep
the general case. Node confirmed that a species constructor used by
`split` ran the loop, producing 8, both directly and through a method.
Object flow alone reached neither body. A construction-site check also
misses constructors that built-ins call with the original `new` site.
The proof now checks all references by the names of the class and its
imports. It declines uncertain imports, dynamic scope, access by
`.constructor` and destructuring that spells that name. A self-import
and a constructor extracted by destructuring had both bypassed a check
limited to other modules and explicit member reads.

The direct-call check accepts a top-level `const` or a `var` whose only
store is the class initializer. The class must have only an ordinary
constructor and named methods. Each body still has to pass the capture
check. A method that uses the expression's inner name keeps its closure
even if its constructor gets a direct call. The test for a leading
`super()` now computes the call once.

Combining `new C(1)` with `Reflect.construct(C.bind(null), [2])` now
gives Node's `1:2`. Both instances keep the ordinary representation.
The same holds when a helper binds the constructor twice. With
`let C = class C { constructor(n) { this.n = n; } }`, the helper
`function bind(T) { return T.bind(null); }` and `var B = bind(bind(C))`,
even `new B(2).n` alone had trapped with no structs. Bound calls
and bound construction share the existing recursion guard, with a
separate result cell per operation and binding context. A class
declaration used as a target via the same two wrappers also trapped.
Marking each actual bound construction target as used indirectly
keeps that path general for all kinds of constructor. The controls
binding a result back into one or two binding sites terminate and agree
with Node. The argument summary retains the known prefix and merges
any further arguments into its tail once recursion is detected.

The final compiler passed all 57 tests in the issue suite with one
worker. Four species tests then switched to a computed key to exercise
the binding check independently. Two cases added a named export and a
script variable. All six passed on the same compiler, covering the 59
cases now in the suite, including comparisons with Node on WasmGC and
Linear. Earlier revisions passed 76 of 76 tests across three files
(including object flow and general construction) and 168 of 168 across
six files (including class declarations, modules and destructuring).

On Darwin arm64 with Node 25.9.0, both WasmGC builds passed all 3 driver
cases for `MagicString.append().toString()` and agreed with Node for 28
additional seed and batch-size pairs. Both modules had zero imports.
The benchmark rotated JS and both binaries through all six permutations,
using 150,000 iterations per batch, a new seed each round, 12 warmup
rounds and 36 measured rounds. Every batch's checksum was checked. The
table gives medians per operation in the first run.

| Runtime | Foreground CPU | Wall time | O4 bytes |
| --- | ---: | ---: | ---: |
| WasmGC at fd71c6b87d49a3 | 189.22 ns | 190.59 ns | 418,068 |
| WasmGC with this change | 33.57 ns | 33.52 ns | 402,131 |
| Node JS | 2.21 ns | 2.19 ns | — |

The changed module was faster in 36 of 36 pairs. The median paired
reduction was 81.30% for CPU and 81.56% for wall time. The O4 module
shrank by 15,937 bytes (3.81%).

The final build again passed all 3 driver cases with checksum 4. Both
the raw module (577,883 bytes) and the O4 module were byte-identical to
the paired candidate. The O4 SHA-256 was
`16ce6dd59814a25403de5db7199dafde400b6399de742f9cc208519dcc4eb78d`.
The same comparison under heavier load measured
256.99 → 61.05 ns CPU (2.33 ns JS) and 405.57 → 85.02 ns wall time
(3.45 ns JS). The median paired reductions were 78.18% for CPU (36/36
faster) and 82.03% for wall time (35/36 faster). Node remained faster
in both runs.
