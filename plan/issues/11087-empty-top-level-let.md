---
id: 11087
title: "A top-level `let x; x = 1;` compiles again"
status: done
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: ir
language_feature: let declarations
goal: standalone-mode
sprint: 79
related: [10930, 7831]
assignee: "ttraenkler/claude-test262"
---

# A top-level `let x; x = 1;` compiles again

## Problem

```js
let a;
a = 1;
```

js2 refuses this program: "Phase 1 requires an initializer for 'a' in <module-init>". It does so on main 1552484f91 and
76d83f5893. Test262's `staging/sm/strict/8.7.2-01.js` is this program, and it was the only test that js2 refused in the
full run of runtimes.js.org (54,111 tests, 2027-01-01 and 02).

Since #10930 the analysis knows that such a name holds a number for all code that runs after the store. The rule for the
home of a top-level `let` took that as a reason for a typed global. But the declaration stores `undefined`, which a
typed global does not hold, so the lowering refused it.

## Implementation Plan

`storesCarry` in `src/ir/dynamic/source-dynamic-provenance.ts` answers whether any store of a top-level name, its
declaration's own included, may be the dynamic value. It passed over a `let` without an initializer, whose declaration
stores `undefined`. Now that store counts as any other, so such a name has the dynamic home. No new rule and no new arm in
the lowering. The names in the heads of loops are locals and not asked about here.

Acceptance criteria: the program compiles, a read before the first store finds `undefined`, no line is added to the
compiler.

## Result

`tests/issue-11087-empty-top-level-let.test.ts` compares programs with the engine; five of them were refused before. No
program gets slower: every `let` without an initializer that had a typed home was refused.

Not done: with a proof that no read comes before the first store (`holdsScalar`), such a `let` could have a typed global,
as a `var` has. That needs an arm in the lowering.
