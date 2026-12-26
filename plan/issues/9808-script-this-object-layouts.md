---
id: 9808
title: "An object stored in `this` at the top of a script can be read again"
status: done
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: s
complexity: S
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
language_feature: this
goal: ir-full-coverage
sprint: current
related: [8948, 9589]
---

# #9808: an object stored in `this` at the top of a script can be read again

```js
function C() { this.m = 1; }
new C();
this.o = { p: 1 };
if (o.p !== 1) throw 1;
```

This script stops with `RuntimeError: unreachable`. The same happens for an array, for an instance of `C`, and in `with (o)`. Without a
`new` in the script it works.

A file without `import` or `export` runs as a script, so `this` at its top is the global object. The analysis that decides which objects
become structs (#8948) looked only at the goal that the options name, and took a file without one for a module. There `this` is `undefined`,
so the store led nowhere and the object became a struct, which the code that reads a global by its name cannot read.

## Implementation Plan

- `sealedProgramFacts` asks `planSourceGoal`, as the code that lowers `this` does. No second rule for the goal of a file.

Acceptance: the scripts of `tests/issue-9808-script-this-object-layouts.test.ts` complete as they do in Node, the tests of structs pass, and
the compiler has one rule for the goal of a file.
