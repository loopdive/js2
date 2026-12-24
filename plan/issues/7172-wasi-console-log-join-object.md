---
id: 7172
title: "console.log prints [object] (ordinary pipeline) or stops (Prepared path) instead of the object"
status: done
sprint: current
created: 2026-10-26
updated: 2026-12-24
completed: 2026-12-24
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: codegen
language_feature: arrays
goal: correctness
parent: 6979
related: [7151, 7164, 7166]
---

# #7172 — wasi `console.log` of a call result prints `[object]`

Found by PR #6918 (#7151) and its round-2 review; related to #7157 (standalone `console.log(number)`). Pre-existing on `origin/main`, `--target wasi`:

```js
const s: any[] = ["b", "a"];
console.log(s.join());        // "[object]"   (node "b,a")
const t = s.join(); console.log(t);   // "b,a"
```

Also `console.log(e.message)` in a catch prints `[object]` on wasi (seen while fixing #7168).

## Implementation Plan (2026-10-26; implement on Opus)

1. Dump the wasi WAT for both forms and name the difference: the direct call result is probably typed as an anyref/externref string that the wasi `console.log` lowering formats through the generic object path instead of the string path.
2. Fix the wasi `console.log` argument lowering (`compileConsoleCall`, `src/codegen/expressions/builtins.ts`, wasi branch) to classify the runtime value (native string → string write) rather than its static carrier type; share the classification with the #7157 standalone fix if that has landed.
3. Tests: `tests/issue-7172-wasi-console-log-strings.test.ts` with `join()`, `toString()`, `e.message`, template literals and a const-bound control, on wasi vs node.

Acceptance: node output on wasi; other lanes byte-identical; equivalence gate no new regressions.

## More reproducers (review #7936, main `a9df2da8`, 2026-12-09)

Same placeholder, wider than call results: every argument whose static type
is not a plain string/number/boolean ends in the `[object]` branch of
`emitWasiValueToStdout` (`src/codegen/expressions/builtins.ts`), including
`any` values that are numbers or strings at run time.

```ts
const v: any = JSON.parse(`{"a":1}`); const x = v.a; console.log(x);  // [object]   (node: 1)
const y = JSON.parse(`[1,{"b":2}]`)[1]; console.log(String(typeof y)); // [object] (node: object)
console.log("x" + [1, 2]);                                             // [object]   (node: x1,2)
console.log([3, 1, 2].sort().join(","));                               // [object]   (node: 1,2,3)
console.log((1.5).toFixed(1));                                         // [object]   (node: 1.5)
console.log(/a(b)/.exec("xab")![1]);                                   // [object]   (node: b)
```

`const e = "x" + [1, 2]; console.log(e.length)` prints `4`, so the values are
right and only printing is wrong. The string branch also asks the raw checker
(`ctx.checker.getTypeAtLocation`) rather than `ctx.oracle`. A fix should
route every non-scalar argument through the runtime `ToString` (or the #7136
output provider) instead of adding more static cases.

## Seen again on Wasmtime 52 (2026-12-24, main `93444e9a1`, #8915)

`console.log` prints `[object]` for `JSON.parse(..).n`, `map.get("a")`,
`numbers[0]`, a template literal of a dynamic value, `encodeURIComponent("ü")`,
`null`, `undefined`, arrays and objects. Release 0.71.0 does the same for the
ones tried. It is the only output most programs have outside Node, so the
priority is now high. `process.stdout.write(String(x) + "\n")` works.

## Prepared path (2026-12-24)

Measured on main `be2e654e7`, standalone: `console.log` of an array, object or
function stops at the run-time abort `console output of an object`; so does a
`util.format` string (`"%d items"`). The ordinary pipeline prints `[object]`.
This part fixes the Prepared path. The ordinary pipeline follows below.

### Implementation Plan

- node's inspection is written once, in TypeScript, under `src/stdlib/console/`
  (one module per concern: layout, keys, class names, one module per family of
  built-in objects, format strings). It replaces the five console methods and
  hands the realm's own method one finished string.
- `scripts/build-realm-libraries.mjs` writes it as text parts to
  `src/stdlib/generated/console-library.ts`; `--check` runs in the tests.
- It joins a program as a realm library (#8373, `realm-library-supply.ts`), so
  both backends get it without backend code.
- Only a program that needs it gets it: its first compile holds a console abort
  site, and its text passes `console` something whose type is not primitive
  (`src/compiler/console-uses.ts`). Optional parts (Map and Set, Date, RegExp,
  typed arrays, wrapper objects) join by the names in the program.

Acceptance: node's output for every case of the test on both backends; a
program that prints primitive types only is byte-identical; one module per
concern, no backend arm.

### Result

- `tests/issue-7172-prepared-console-objects.test.ts`: all 43 argument lists
  print as in node when node runs the library; samples of them on standalone
  and linear memory. A local comparison of 64 compiled cases differed only in
  `%o`, which prints as `%O` on purpose.
- Cost, measured on standalone: `console.log({ a: 1 })` compiles in about 11 s
  instead of 1 s and grows from 46 kB to 519 kB (338 kB after `wasm-opt -Oz`,
  90 kB of that gzipped).
- Not covered: a Promise prints `<state unknown>`, `%o` has no hidden
  members, a Map or Set iterator shows `<items unknown>`, and `eval` text that
  alone names `console` still stops. So does a program whose object the checker
  takes for a number or string, or whose `%` directive is in text that is only
  known at run time. The library reads some built-ins (`Array.prototype.push`)
  when it prints, so a program that replaces one of those changes its output.
- Libraries now also join programs of several files: `startupSources` of the
  unit inventory runs them first and keeps the modules' own import order.
- The cost grows with the program, because a call through an unknown value gets
  a branch per kind of callee: one assembled test262 file (12 kB of source)
  whose `print` handed an untyped value to `console.log` took 35 s, 1.46 GB and
  1,396 kB instead of 3.4 s, 0.4 GB and 177 kB (Node 25, self-checks off,
  2026-12-24). That stopped the queue's guard suite. The test262 runtime
  (`scripts/test262-fyi-runtime.js`) now prints the string value, as test262
  defines `print`, so tests compile as before. A user's program with an untyped
  `function log(x) { console.log(x) }` still pays; following the arguments of
  its calls (`log("a")`) would spare most of them. Open.

## Ordinary pipeline (2026-12-24)

Project-lead decision of 2026-12-24: fix the ordinary pipeline too, as the npm
package uses it, although it is otherwise frozen.

### Implementation Plan

- The console library of the Prepared path is the only text of node's
  inspection. The modules that need more reflection than the ordinary pipeline
  has (built-ins, class names, functions, kinds of objects, `%s`) get a second,
  small version in `src/stdlib/console/ordinary/`. Reason, measured on standalone:
  `Object.getPrototypeOf` of an `any` value adds 640 kB, reading a built-in
  prototype as a value 600 kB; `instanceof` and `Object.prototype.toString` cost
  next to nothing.
- `src/compiler/console-prelude.ts` puts it in front of a program as a source prelude, as
  `Intl.ListFormat` does, and wraps the arguments of each console call. Only a
  program that may print an object by its types gets it (`console-uses.ts`), after
  its first analysis. If the program does not compile with the library, it
  compiles without it.
- The insertion of preludes, written twice before, moves to `src/source-prelude.ts`,
  and their order for one file to `src/compiler/source-preludes.ts`.
- Index reads of a tuple through `any` (`Object.entries(o)[0][1]`) answered
  `undefined`: `__extern_get` and `__extern_has` get an arm for them.
- WASI: a value whose type only the run knows prints its string.

Acceptance: node's output for the test's programs on standalone and WASI; a
program that prints primitive types only has no library.

### Result

- `tests/issue-7172-ordinary-console-objects.test.ts`, on standalone and WASI.
- Cost: `console.log({ a: 1 })` grows from 92 kB to 428 kB (332 kB with `-O3`, 94 kB
  gzipped) and compiles in 5 s instead of 1 s.
- Not covered: classes print as functions and functions without their own
  properties; typed arrays print as arrays, an `ArrayBuffer` without its bytes; the
  class name of an error subclass that sets no `name` is `Error`; no symbol keys;
  `new Object(5n)` throws; `const { log } = console` and a program that replaces or
  shadows `console` or a built-in the library uses keep the old output.
- Found on the way and not fixed: in WASI modules a date of unknown type has no
  methods (`(x: any) => x.toISOString()`), `JSON.stringify([new Date(0)])` is
  `[null]`, a callback with a rest parameter passed to `forEach` traps, `value
  instanceof Uint8Array` is false for a value of unknown type.
