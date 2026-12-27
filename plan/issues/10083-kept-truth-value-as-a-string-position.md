---
id: 10083
title: "IR path: a truth value kept as a number in a variable and used as a string position fails to compile"
status: done
created: 2026-12-27
completed: 2026-12-27
priority: high
feasibility: easy
reasoning_effort: low
task_type: bug
area: ir
language_feature: strings
goal: npm-library-support
related: [8934, 9695]
---

# #10083 — `const i = +!none; text[i]` does not compile

## Problem

```js
function twice(text, none) { const i = +!none; return text[i] + text.slice(i); }
```

Compiling stops with `native source object ABI: inconsistent call signatures`, on both backends (main 8fb0c814c,
2026-12-27). The npm package `glob` 13 does this in its pattern parser and does not compile at all.

#8934 fixed the same fault where the conversion back, `i32.trunc_sat_f64_s`, stands beside `+`. Here `i` has other uses,
so the integer pass keeps a word for it, and `wordOf` hands that word, a boolean, to the call as a position.

## Implementation Plan

- `src/ir/passes/narrow-integers.ts`, `wordOf`: the one place that gives an instruction a word. It answers a boolean's
  word only to an operator, whose result is a number whatever its operands are typed as; every other user gets the
  conversion of the f64.
- This covers the case of #8934, so its special case in `convertWord` goes.

### Acceptance

1. The function above, and `glob`, answer as Node does on the backends they are measured on.
2. Programs without a truth value used as a number keep their bytes.
3. Quality: `wordOf` holds the rule for every consumer; `convertWord` has no special case.

## Result

`tests/issue-8934-converted-boolean-as-position.test.ts` has the new row; it fails without the change. `glob`'s program of
the runtimes page compiles and gives Node's answer.

PR 9695 rewrites this pass onto columns; whichever lands second takes the row and the rule over.
