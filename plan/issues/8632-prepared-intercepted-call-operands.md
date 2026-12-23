---
id: 8632
title: "JSON.stringify(v) of a value the checker can type, and of one without a JSON text, on the Prepared path"
status: done
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: medium
feasibility: medium
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [8363, 8376, 8628]
depends_on: [8628]
---
# JSON.stringify(v) of a value the checker can type, and of one without a JSON text

## Problem

from-ast intercepts the one-argument `JSON.stringify(v)` as `dyn.json_stringify`, which takes a dynamic value and answers a
string. That fits the harness and little else:

- `JSON.stringify(123)`, `("a")`, `(true)`, `({ a: 1 })`, `(function () {})` are refused: "JSON.stringify of f64 operand is
  deferred". The call with a second argument takes the same values.
- `JSON.stringify(undefined)`, of a function or a Symbol ends at the run-time abort "of a value without a JSON
  representation". The answer is `undefined`.

Counted in the run of issue 8628 (2026-12-22, 87 files that mention `stringify`): 14 `JSON/stringify/value-*` files and
`JSON/rawJSON/basic.js` name the first refusal.

## Implementation Plan

- **Operand.** Where closures are function objects, the arm converts its operand with `functionObjectDynamicValue`, the
  helper every other dynamic call uses for its arguments, instead of refusing. `Object.prototype.toString.call(v)`, the arm
  above it, has the same refusal and takes the same helper.
- **Result.** `dyn.json_stringify` gets the result type its builder is asked for: `string` on the legacy lane, which has no
  other; dynamic on the Prepared path, the shared function's own answer. A string, number
  or boolean always has a text, but gets no result type of its own: one form is enough. The abort and the test before it go away.

### Acceptance criteria

- The probes of both groups agree with node.
- The files named above pass, or what else blocks them is named here.
- No test262 file is lost; the harness-only program does not grow; a use of the result grows by its `undefined` case alone.
- Legacy output is unchanged.
- No second operand conversion; no new instruction kind.

## Result (2026-12-22, base 81e3d5fe, standalone, `TEST262_COMPILER_PATH=ir`)

303 test262 files that call one of the two built-ins: 110 passed before, 129 after, none lost: 14 `JSON/stringify/value-*` files and 5
`Object/prototype/toString/Object.prototype.toString.call-*` files. Two files get further and still fail:

| File | Reason |
| --- | --- |
| `JSON/rawJSON/basic.js` | `JSON.rawJSON` (PR 8581) |
| `Object/prototype/toString/symbol-tag-override-primitives.js` | the realm does not honour `@@toStringTag` |

| Program | Bytes before | After |
| --- | --: | --: |
| `assert.js` + `sta.js` + one assertion | 110,974 | 110,949 |
| `JSON.stringify(o)` | 55,808 | 55,789 |
| `JSON.stringify(o)` of a parameter | 55,818 | 55,809 |
| `"a" + JSON.stringify(o) + "b"` | 55,858 | 55,918 |
| `JSON.stringify(o).length` | 55,825 | 56,010 |

**Lands after PR 8577.** `Object.prototype.toString.call(true)` in a program that sets `Boolean.prototype[Symbol.toStringTag]`
(Number's and String's alike) answers `[object Boolean]`, where it was a refusal: the operation ignores a primitive's tag. A
dynamic operand has the wrong answer already. PR 8577 reads the tag for primitives too, so this waits for it and does not
repeat it.

**Review.** A reviewer without the author's conclusion ran about 280 programs against node and the base: none that worked before
fails now, and the ordinary pipeline's binaries are the same (6 programs, standalone, wasi and linear). Fixed: a false comment
on the shared helper; the result's kinds were not recorded, which cost 0.3 to 0.4 KB per use. Answered: the tag, above.
