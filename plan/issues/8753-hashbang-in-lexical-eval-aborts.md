---
id: 8753
title: "Prepared path: an eval text with a hashbang line and a let aborts at run time"
status: ready
sprint: current
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: s
feasibility: easy
reasoning_effort: low
task_type: bugfix
area: ir
goal: ci-hardening
related: [7363, 8739]
---

# #8753: Prepared path: an eval text with a hashbang line and a let aborts at run time

```js
var seen;
var cb = {
  o: function () {
    seen = 1;
  },
};
function run() {
  eval("#!x\nlet a=1; cb.o();");
}
run();
```

compiles and ends at an `unreachable` trap; node runs it. With `//x` in place of `#!x` it runs. This is the red test
"preserves a leading hashbang comment in the new lexical block" of `tests/issue-7363-lexical-eval.test.ts` (seen on main
9992f304, 2026-12-23).

## Cause

A hashbang comment is valid only at offset zero. The eval text moves into a block, `{\n<text>\n}`
(`lexicalEvalBlockText` in `src/ir/eval/isolated-activation-eval.ts`), with its `#!` unchanged, so the block does not
parse and is left out of the program (`units.sources` lists `test.js` alone). The caller in
`src/ir/eval/literal-dynamic-code.ts` rewrites `#!` to `//` for the activation kind only.

## Implementation Plan

- One place rewrites the hashbang for both kinds: the block builder gets the rewritten text or does it itself.
- No second copy of `startsWith("#!")`.

### Acceptance criteria

- The red test passes; the 805 programs of `scripts/prepared-byte-identity.mts` stay identical.
