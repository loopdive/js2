---
id: 10751
title: "One computed read such as `value[key]` takes the fixed fields away from every object of a program"
status: done
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
feasibility: medium
reasoning_effort: high
task_type: performance
area: ir
goal: performance
related: [8948, 9698, 10187, 10199, 10737]
---

# Computed reads of structs

## Problem

The small interpreter of the comparison with Rust and Bun evaluates `a[i]` of its own language as
`evaluate(node.object)[evaluate(node.index)]`. The analysis has to assume that any value of the program stands before the
bracket and any text in it, so no object of the interpreter gets a struct: neither its scopes nor the 21 kinds of tree
nodes. With that one line changed by hand it has 22 kinds of structs and runs in 7.5 instead of 11.3 ms (native, clang
18, measured 2026-12-31 on 599077588c).

Five things refuse the structs, each alone:

1. A read under an unknown name counts as a use of all properties (`AbstractObject.listed`), like `Object.keys`.
2. `general-uses.ts` accepts an access without a spelled key only where the key is an index.
3. The value of such a read can be `Array.isArray` or `Map`. Where any built-in gets it as an argument, `args[0].push(args[1])`
   for example, no object of the program is a struct (`areAll`).
4. `args[0].push(args[1])` on a struct needs the call twice in the code, which only names and literals as arguments allow.
5. `conversions.ts` takes `Array.prototype` for an object that is only like an array, and a Map for one whose text comes
   from what it holds. So everything that `push` stores or a Map holds counts as converted by a built-in.

## Implementation Plan

Target structure:

- `object-flow/objects.ts`: `readUnder(key)` notes a computed read of the file's own code apart from `list`. Only a store
  still makes `isIndexedUnder` true. An instance that holds elements beside its struct (#10187) and is read under any
  name stays an ordinary object, because the read could tell where the elements are.
- `classes/indexed-accesses.ts` (new, takes `isIndexed` out of `sealed-facts.ts`): the fact of an access without a
  spelled key, now with a `SealedAccess` for each name that the key can mean and an instance has as a field or accessor.
- `classes/indexed-instances.ts`: the read of a struct turns the key into a property key once, compares it with those
  names and reads each with the existing `SealedMember`, so types, getters and several classes need no new code. Any
  other key goes to the prototype, as before. For `__proto__` the getter gets another object with the same prototype.
- `object-flow/program-flow.ts`: `#readUnder` lets such a read of an instance find a method of `Object.prototype`, which the
  analysis leaves out for all other computed reads. Those methods do not run on a struct, so an instance that one of them
  gets stays an ordinary object.
- `classes/general-uses.ts`: `isAnswered` accepts these reads under the condition of #10187 (arrays reach the access too),
  for at most 300 comparisons in the program, and not where a getter has a symbol for its name; `CALLS_NO_ARGUMENT` names the built-ins that call none of what they get;
  `isShort` allows a property of a name as an argument that stands twice.
- `conversions.ts`: `Array.prototype` is an array, and `Map`, `Set`, `WeakMap` and `WeakSet` have a text of their own.

Reuse: the chain of name tests of #10719 (`dynamic/named-keys.ts`, with a case for all other keys), `SealedMember`, `canMeet`, `prototypeSlot`, `js.object.create-with-prototype`, `PROPERTY_KEY_HELPER`. Removed: four
definitions of `Access` and the copies of `isAccess` beside them, now one each in `source-index.ts`; `canBeSealed` moves
to `ProgramFlow`.

Quality criterion: no second lowering of a field read, no second chain of name tests, no new case in `sealed-members.ts`, no function over 300 lines.

Correctness: the same output as Node for keys with a `toString`, symbols, numbers, inherited names, getters, `__proto__`,
null and undefined as receivers, and programs that also store, delete, list or call under computed names, on WasmGC and
on linear memory.

## Result

Interpreter, native build with clang 18 on Linux x64, 2026-12-31, best of three runs in turn, both sides with #10737: 10.5 ms
before, 7.0 ms after. The parser alone stays as it was (2.39 and 2.41 ms, measured before the merge with main).

The gain needs a program that keeps the result to itself. Where `interpret` is exported, or its result goes to `console.log`
as it is, the scopes stay ordinary objects and the time does not change: the result can be a function of the interpreted
program, which holds its scope, and whoever gets it can look inside. A text made of the result is fine.

`tests/issue-10751-computed-reads-of-structs.test.ts` compares each case with Node. A key such as `["x", "y"][i]` on an
instance keeps the struct now, so two cases of `tests/issue-10187-indexed-instances.test.ts` changed their expected
structs, not their answers. 280 random programs and 38 written by hand gave the output of Node on both backends.

Where the source tells all names that the key can be, #10719 answers the access; this issue covers the others.

### Review

An adversarial review by an agent with fresh context found three kinds of programs that main answered right and the first
version did not, and one cost:

| Finding | Answer |
| --- | --- |
| A getter under a symbol got the prototype as `this` | such instances are ordinary objects |
| `any(p, "hasOwnProperty").call(p, k)` threw | the read finds the methods of `Object.prototype` in the analysis |
| `[p].map(...list)` with `isPrototypeOf` in the list threw | `general-uses.ts` looks into lists that are taken apart; this also fixes the same with a literal, which main gets wrong |
| 60 reads of 25 classes compiled in 13.1 instead of 2.7 s | the limit counts the whole program: 2.8 s |

A test of #9974 found one more: the analysis that may not follow unknown keys, which runs where the first one gives up,
followed those of `Object.prototype` and gave up as well. `BuiltIns` answers that now in one place (`#follow`).

Quality findings, all fixed: an import cycle at run time, the copies of `isAccess`, two meanings of `isOfElement`, the names
collected in two places, an unclear comment, and `#readNamed` without its own step for `__proto__`.

### Line budget of the layer (#10761)

The change adds 106 code lines to the middle layer. It takes 258 out of the same layer: the emission transaction of
`prepared-program/program.ts` with its candidate types, and the five error codes only it raised. Nothing could reach it:
`beginEmission` had no implementation, and the two `Object.freeze` statements behind the class kept it from being
reported by `check:dead-exports`.
