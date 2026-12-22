---
id: 8509
title: "Prepared path: one shared function per dynamic operation instead of a copy at every site"
status: in-progress
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: l
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
related: [7756, 7777, 8094, 8102, 8374, 8455, 8523, 8553, 7354]
---

# One shared function per dynamic operation

An operation on a value of unknown type (`f(x)`, `new C(x)`, `o.x`, `a + b`) is written out at every site, once for each
kind of value the program may hold. A test262 file with `propertyHelper.js` therefore takes 9 to 12 s CPU to compile, and
the retry limit is 10 s. The site should keep its short guarded path and call one shared function for the general form.

## Measured with the throwaway prototype of #8374

2026-12-22, main 999d893268 with PRs 8398 and 8430 and `claude/ir-8337-spread-construct` at f02798f881, target
`standalone`, Prepared path required, load about 8, CPU of a compile in a fresh process. The prototype turns the whole
operation into a call and keeps no inline path.

| Program | CPU now | CPU shared | Bytes now | Bytes shared |
|---|---:|---:|---:|---:|
| `Object/defineProperty/15.2.3.6-4-100.js` (median of 3, alternating) | 9.7 s | 7.9 s | 299,039 | 256,757 |
| Temporal library of #8375, 1,168 lines (one run) | 16.8 s | 12.6 s | 524,790 | 396,753 |

Both rows use the fixed set below. With variants per constant argument and per known kind the first program needs 162
functions instead of 62, 8.3 s and 256,934 bytes, so variants gain nothing.

Where the IR instructions come from in `PlainTime/length.js` with `propertyHelper.js`, compiled as an ordinary program:

| Operation | Share | Sites |
|---|---:|---:|
| call through a value | 19.5 % | 41 |
| `new` of a value | 15.4 % | 19 |
| read of a computed key | 14.3 % | 15 |
| `+` | 9.1 % | 76 |
| body of the realm's built-in caller (#8455) | 6.8 % | 1 |
| string method call | 6.4 % | 25 |
| read of a named property | 4.7 % | 130 |

The share grows with what a program may hold. With every kind held, as an image (#8374) needs, a call is 71.0 %, `new`
14.3 % and a named read 8.5 % of 609,744 instructions.

Run time of the prototype in hot loops (median of 9), the reason for keeping the guarded path inline:

| Loop | Now | Shared, no inline path |
|---|---:|---:|
| property read | 9.8 ms | 11.4 ms |
| property write | 4.1 ms | 5.5 ms |
| method call | 20.2 ms | 22.3 ms |
| array index | 13.9 ms | 18.3 ms |
| `new` | 38.4 ms | 38.7 ms |
| `push` | 15.2 ms | 16.5 ms |
| typed arithmetic, control | 73.0 ms | 76.6 ms |

## Implementation Plan

### What is a function

One function per operation, and for these selectors only:

- the number of operands of a call or a `new`;
- the realm constructor (`new Error(…)`);
- the built-in method a named call may reach (`x.push(…)`), one per rung of `heldBuiltinRungs`;
- a mode the language gives the operation: strict or sloppy, loose or strict equality;
- a property name whose read has its own rule in `constantRead` (`prototype`, `length`, …).

Never per constant argument, per known kind of an operand, per source name or per site. The set is a closed union type in
one module and a function's name is derived from its member, so a variant cannot be added by passing a string. Ten sampled
programs together needed 50 functions.

### What stays at the site

- The guarded path, in the form of #7756: the receiver is an ordinary object, the callee is a source closure.
- An operation whose operand kinds are known. Its code is short already.
- A refusal. The site decides whether the program supports the operation before it calls the function, so a refusal keeps
  its function and position.

### One mechanism

`src/ir/objects/to-primitive-helpers.ts` (#7777) lifts a function for each helper symbol a site calls, and the dynamic-value
legalization writes its body as the algorithm. It is extended from conversions to operations and renamed for it. The
algorithms stay where they are (`dynamic-function-operations.ts`, `dynamic-prototype-methods.ts`,
`dynamic-member-access.ts`) and get one caller more. Nothing is copied.

| Existing | Becomes |
|---|---|
| `sharedConversionFunction`, `sharedConversionCall` | the conversion members of the union |
| `propertyReadBase` with its own lifting and usage record (#7756) | the shared function of the named read; its own lifting goes |
| algorithms inside `__realm_builtin_caller` (#8455) | one shared function per built-in, lifted by the same module |
| `cold-branches.ts` (#8094), after emission | stays for arms the IR does not see; its site count must fall, else the split is wrong |
| method regions (#8102) | unchanged; they work on the guarded path |

### Steps, one PR each

The order puts first what blocks other work: the built-in caller of #8455 took 5.3 s and 3.9 GB to compile in V8 in the
image of #8374.

| Step | Issue | Lane | What |
|---|---|---|---|
| 1 | #8455 (PR 8536) | E | One function per built-in. The built-in caller keeps only the identity tests. |
| 2 | #8523 | E | A call through a value with a constant key, `f(o, "x")`, goes to the built-in caller like any other. It was written out at its site because the caller could not tell whether the realm lacks the key. The realm answers that at run time (`js.object.unheld`). |
| 3 | #8553 | J | The rest of the call through a value, then `new` of a value. |
| 4 | own issue | E | Read of a computed key, then of a named property. Removes the separate lifting of #7756. |
| 5 | own issues | open | `+`, string method calls, writes, `delete`, `in`. |

They land in this order. Two rules hold for every step, because an image (#8374) looks a function up by its name:

- A name depends only on the operation and its variant, never on what else the program holds or on the order of its source.
- The iterator operations (`__ir_dyn_iterator_*`) are not lifted one by one: they share state through locals of the
  function they stand in.

Each PR carries this table before and after: CPU (three alternating runs in fresh processes) and bytes for
`15.2.3.6-4-100.js`, `PlainTime/length.js`, `slice/create-species.js` and one program without the harness; the loop table;
the number of shared functions.

### Open

- Settled: an abort inside a shared function has one site id for all its callers. The text stays, the source position is
  lost.
- A constant key is no longer visible to the realm's requirement analysis (`readsRestrictedFunctionKey` and others), which
  then holds more. The prototype was smaller all the same; count it.

### Acceptance

Correctness

- `tests/issue-7777-*`, `tests/issue-7756-*` and the tests of the operation pass; the same verdicts on a scoped test262
  sample of the operation, both sides run here.
- Output is byte-identical for a program that needs no general form, and for the JS host.

Speed

- No loop of the table is more than 5 % slower than now, measured alternately with the typed loop as control.
- Acorn's self-parse is not slower. Session B measures it with
  `node tests/dogfood/acorn-prepared-paired.mjs out.json forward main=main.wasm candidate=candidate.wasm v8=tests/dogfood/.acorn/package/dist/acorn.mjs`
  and again with `reverse`.

Quality

- One lifting mechanism, one list of operations, no second copy of an algorithm. Each step removes the in-place form it
  replaces.
