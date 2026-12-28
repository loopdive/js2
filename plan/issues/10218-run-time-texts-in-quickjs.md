---
id: 10218
title: "Run the texts of eval and Function that only run time knows in QuickJS, linked on demand"
status: done
completed: 2026-12-27
sprint: current
created: 2026-12-27
updated: 2026-12-28
priority: high
horizon: l
feasibility: hard
reasoning_effort: high
task_type: feature
area: runtime
language_feature: eval
goal: ir-full-coverage
related: [10186, 9378, 8981, 9861]
assignee: "ttraenkler/claude-run-time-eval"
origin: "Project lead, 2026-12-27 20:22Z: no interpreter of our own, code is either compiled ahead or runs in QuickJS, linked on demand; 20:26Z: link it now, during the pause"
---

# #10218: Run-time texts in QuickJS, linked on demand

An `eval` or `Function` whose text js2 cannot work out while it compiles trapped. Such a program now contains QuickJS, and
no other program does. js2's own interpreter stays removed (#10186).

## Implementation Plan

**Target structure**, one concern per module:

| Where | What |
| --- | --- |
| `scripts/quickjs/` | compiles quickjs-ng with `engine.c`: one export, one import, which exchange numbers |
| `src/stdlib/run-time-code/` | the JavaScript on both sides: `wire` (a line of numbers), `membrane` (proxies for the other side's objects, the same code on both sides), `guest` in the engine, `host` in the program |
| `src/ir/eval/run-time-text.ts` | which calls the library gets, with what a direct `eval` sees around it |
| `src/compiler/run-time-code-library.ts` | the library as a realm library, and the engine's bytes |
| `src/compiler/joined-engine.ts` | puts the engine into the finished module |

**Reuse.** Realm libraries (#9861) for the JavaScript, the rewriting of texts of #9378, `src/link` for reading the engine and
renumbering its instructions, the host call rows for the call into the engine. The engine comes in last, so neither target
needs a second way: WasmGC, linear memory, WASI and native programs take the same step.

**Removed duplicates.** Copying a body with an index map is shared with C libraries (`joined-library.ts`).

**Acceptance criteria**

1. The texts of `tests/issue-10218-run-time-texts.test.ts` answer as in Node, on WasmGC and on linear memory.
2. A program whose texts are known has the same bytes as without the feature.
3. Quality: the engine is joined in one way for all targets (`takeMemory` alone tells them apart); the membrane exists once; no function over the size budget.

## Decisions

- **A bridge of proxies, not copies**: identity, getters, callbacks and classes work both ways. The older design document
  rejected QuickJS because handles would break identity; one proxy per object keeps it.
- **Built-ins are the engine's own**, but `instanceof` holds across: constructors and prototypes of the classes that the
  program names stand for each other, and the generic methods of `Object`, `Array` and `Function` too.
- **`with` for scopes**: a direct `eval` runs inside `with (scope)`, where `scope` reads and writes the function's variables.
- `Function` as a member of a list or a record is taken for a type (`type: Function`) and brings no engine.
- Binaryen gets a linear memory program with the engine as an open one: closed, it can split function types in a form that
  native programs refuse.

## Result

`docs/run-time-code.md` says what works and what the limits are. Measured on 2026-12-27 on this branch:

| What | Result |
| --- | --- |
| `export const b = (text) => eval(text)`, WasmGC | 1,773,865 bytes; 1,483,212 with `optimize`; 2,092,847 as a quick build |
| Eight programs without a run-time text, both targets, against main b8c3063893 | the same bytes, but for one with `Proxy`: 22 to 26 bytes more for the fix below |
| 20,000 calls across the border, 10,000,000 turns of a loop inside | 1.7 s, 0.5 s |
| test262 on the IR path: `language/eval-code`, `built-ins/{eval,Function,Reflect/construct}`, `new.target`, subclasses | 999 of 999 |

Also fixed: the fields of a class whose object has a proxy as prototype threw; `getSymbolsInScope` of js2's own checker
listed only globals.

**2026-12-28, follow-up:** a program of several modules that may replace `eval` by a name that only run time knows (every
command that uses `process`) kept its evals of known texts, and they trapped. They are now written into the program behind
a check of `eval`, as in a program of one script.
