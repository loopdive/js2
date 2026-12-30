---
id: 10254
title: Share repeated nested accessor implementations after dynamic legalization
status: done
completed: 2026-12-28
sprint: current
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: performance
area: ir
goal: npm-library-support
related: [10245]
---

## Reproduction

The generated CSSStyleProperties class in jsdom 30.0.1 contains 1,632
getter and setter pairs. Its repeated code depends on property keys and
diagnostic text. The standalone package benchmark exhausted a 12 GiB heap
in code generation on b2c03c1bcc. That observation alone does not identify
the stage or assign the failure to this class.

The first prototype at 9de17239eec61b merged functions while their
literal keys still affected operation selection. Replacing a spelled name
with a capture hid built-ins under `guardKeys`. Even without that option,
primitive reads, deletes, built-in calls and read-only property errors
could change. Resolve every accessor independently before comparing IR.
Even resolved operations can need their literal operands later. The record
initializer verifies its packed slots against literal keys. The realm uses
spelled built-in names to retain members such as the RegExp static getters.

## Implementation Plan

- In `src/ir/from-ast.ts` call `src/ir/classes/shared-accessors.ts` to mark
  ordinary nested accessors by class and kind. Hand only an opaque family
  identity to `src/ir/program/shared-accessor-bodies.ts`. Preserve closure creation,
  captures, descriptor installation and the individual function objects.
- In `src/ir/prepared-program/program-source-units.ts`, compare complete
  bodies **after** dynamic legalization. Check references, selected operations,
  control flow, call targets and capture layout with the existing Prepared
  data comparison. Only differing literal string inputs become private
  capture slots. Skip `guardsKeys`, source maps, suspended functions and
  incompatible bodies.
  Keep the property read helper when a rewritten function needs it in
  `src/ir/dynamic/source-dynamic-contracts.ts`.
- Match up to eight distinct bodies of each size in a class and accessor
  family. A leading built-in read can have the same size as many ordinary
  reads. Keep the names from the realm catalog in the comparison. Bound
  comparisons for classes with many unrelated implementations.
- Supply `rewriteBlocks` from the unit producer to keep unchanged regions.
  Follow representation casts and check that every use of a differing
  string accepts runtime text. Retain the names from the realm and error
  catalogs as constants. Leave unknown uses, packed initializer keys,
  global binding names and arguments map indices literal. Test colliding
  keys and RegExp statics without independent reads
  that could keep the same built-ins alive.
- Before retiring allocations, require at least 16 non-parameter values in
  the initial body and an estimated saving of 2,048 values for the group.
  Deduct all added captures from the values in the removed legalized bodies.
  These thresholds leave room for the cost of each extra closure field.
- Test both native targets against Node and check the number of closures
  using each shared body. Exercise built-in names with key guarding on and
  off, primitive operations, method dispatch, errors, side effects and
  distinct function objects. Measure small and large groups against the
  unshared path and repeat the isolated 128-pair CSSStyleProperties check.

## Scope

Full package validation and performance remain open.
The compiler still lowers and legalizes every member. Extra capture fields
can increase the retained size of a class. No release or compatibility claim
follows from the sample.

## Evidence

The twelve issue checks use Node 25.9.0 and cover standalone and linear.
The guarded control checks 144 ordinary names alongside `Array.from`,
`Array.of` and `Array.isArray`. The ordinary names share a body only without
key guarding. Computed reads of the built-ins return undefined only with
guarding. The primitive and read-only control trapped on both targets at
9de17239eec61b and now completes all 144 checks.

The first post-legalization version lost the getters of `RegExp.$1`,
`RegExp.$2` and `RegExp.lastMatch` when no other operation spelled their
names. It also replaced literal keys of the three- and five-field record
initializers when `aa` and `ai` selected identical packed slots. Both
programs now run on both targets. The latter retains 40 calls of each
initializer. Ten of fourteen neighboring checks pass. Four fail identically
with the unshared compiler at 54cb14dc71e623 and the revised compiler.
Two block-class checks expect a refusal. Two fresh ordinary record checks
expect a five-field initializer in a function expression, one in emitted
WAT and the other via selector 13383.

The comparison below uses 54cb14dc71e623 as the unshared baseline. The
three-getter controls, 96 simple reads and a group of 144 getters reading
`Array.from`, `Array.of` and `Array.isArray` produced byte-identical modules
on both targets. The first fixture in the table reads 144 distinct method
names from a user object and checks their identity and the effects of
`finally`. It shares a single getter body. The CSS fixture takes the first
128 getter/setter pairs verbatim from jsdom 30.0.1 with synthetic bindings
for their surroundings. Both builds completed 128 writes and reads and
512 reaction callbacks. The revised compiler shares one getter body and
one setter body.

For `cssFloat`, the legalized getter calls `__ir_member_get` for the
implementation object. It checks the carrier and reads the named property
with `__property_read_base` and `js.object.get`. The setter keeps both
`js.object.set` and the named error paths. A member can join a group only
if all these operations, their inputs and control flow match after replacing
literal text and normalizing fresh IDs. This preserves the paths for a
receiver that fails the ordinary-object check.

| Fixture | Prepared instructions | Standalone bytes | Linear bytes |
| --- | ---: | ---: | ---: |
| 144 method reads with finally | 10,536 → 7,106 | 107,496 → 81,537 | 214,108 → 184,590 |
| 128 CSSStyleProperties pairs | 33,625 → 12,677 | 422,757 → 303,755 | 560,749 → 397,327 |

For elapsed time, the isolated trials alternated order over 20 pairs and
discarded the first four pairs. Each instance warmed up for 24 calls and
then ran 400 calls for method reads or 128 for the CSS fixture. The median
paired change for method reads was −7.9% on standalone and −19.1% on linear.
For CSS it was −1.8% and −30.6%. The byte-identical 96-read controls
differed by +24.6% and +6.8% respectively. These noisy measurements
cannot establish a speedup.

## Follow-up review

A built-in getter before 144 ordinary ones with the same value count
used to prevent the latter group from sharing. Both orders now share
all 144 ordinary bodies, producing 6,325 instructions and returning
145 as Node does. The reversed case runs in the checked-in suite.
Another test compared 96 getters in two factories with the original
source. It checked the source strings, function names and identity,
swapped receivers, mutable cells and Unicode arguments on both targets.

The syntax helper belongs to the frontend. The IR transformation reuses
the property reader demand from LegalizationProgram. The producer
passes the existing block rewriter because importing the pass directly
would cross an unfinished compiler boundary. A trial migration of the
rewriter to ir-passes reaches wasm/model/instructions.ts through nodes.ts,
which the layer rules forbid. No new dependency exception was added.
