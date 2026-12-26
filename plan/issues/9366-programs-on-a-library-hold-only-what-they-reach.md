---
id: 9366
title: "A program on a compiled library holds only the functions it can reach"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
horizon: m
feasibility: medium
task_type: performance
area: ir
goal: ir-full-coverage
sprint: current
parent: 8635
related: [8635, 9263, 9188, 9227]
---

# A program on a compiled library carries the whole runtime

A program on the compiled console library (#9263) has 3.1 MB and takes 0.65 s to start. Measured on 2026-12-25 at `214995b2f`
(Node 22, a program of three statements that prints objects):

| Part | Size |
|---|---|
| code, 5,122 functions | 2.6 MB |
| function names | 0.23 MB |
| globals, nearly all text constants | 0.2 MB |

The same program without the library has 624 KB when it prints at run time. (The 80 KB in #9263 were a program that had already run
while it was compiled, so its file held little more than the finished output.) Two causes:

1. The library holds the algorithms of all 499 built-ins. The program can use 49 of them. A general tool (`wasm-opt`'s
   removal of unused elements) finds 4 % of the functions unused, because the realm's set-up refers to every built-in.
2. The clean-up of a finished module does not run on a library, so the functions both builds have are 2.7 times as large.

The slow start is the second cause: V8 needs 0.6 s to compile a few functions with a very large number of locals.

## Implementation Plan

Every function of the library is a piece of its own, and the link step takes those the program reaches.

| Part | Where |
|---|---|
| What each function and global of a library refers to, made once with the library and stored with it | `linksOf` in `src/compiler/library-links.ts` |
| What a program reaches from its own functions, globals, exports and start | `reachedFunctions`, same file |
| Whether a program may pick a built-in by a value (`Math[name]`) | `src/compiler/run-time-names.ts` |
| An empty body for each function that is not reached, so that no index moves | `src/emit/append-module.ts` |
| Merging of locals, which the ordinary build has already (`shareLocals`) | `presentLibrary` |

**Built-ins.** The realm's own functions refer to every built-in, to make and to tell them, and run none of them for that. So a
built-in's algorithm counts as reached only where other code refers to the built-in itself or to the text of a key the realm holds it
under. The realm's catalogue gives the keys. A built-in with a symbol for a key, or that the realm holds under no key, always stays.

**Names made at run time.** `Math[name]()` spells no key. The scan that keeps built-in globals pristine already answers which names a
computed read may evaluate to (`mayReadComputedKey`): a program holds the whole library, as before, where that may be a key of the realm.
It also does where it uses `Reflect`, `getOwnPropertyDescriptor`, `eval`, `Function` or `with`. The checker's types play no part: a
key it takes for a number may hold a text (`let k = 0; k = name(); Math[k]()`), and a review found that such programs broke.
Spreading or listing an object is no such use, because the realm's built-ins are not enumerable, and defining a property under a key
the text does not spell is one, because that can change it.

The library's own text counts too. The console library reads properties by computed keys and calls none of what it finds, so
`imageOf` (`src/compiler/library-image.ts`) asks for the small form (`onlyReached`). For every other library nothing is left out.

**Quality.** The passes and the emitter are reused; the reference walk is the instruction walk validation uses.

## Result

| | before | after |
|---|---|---|
| file | 3.1 MB | 2.0 MB |
| start (compile and run, Node 22) | 0.65 s | 0.06 to 0.09 s |
| build with a filled cache | 9.6 s | 9.6 s |

A program that picks built-ins by a value has 2.9 MB.

31 programs that use many different built-ins were built on the library in both forms and compared with Node: 24 print the same, and
the 7 others differ with the whole library as well (`Map.groupBy`, tagged templates, `normalize`, `localeCompare` and others).

What is left of the 2.0 MB: the console library's own functions, which test every kind of value at each `x.name`, and the realm's
set-up.

## Acceptance criteria

- [x] A program holds only what it reaches, and prints the same
- [x] A program that picks a built-in by a value holds everything
- [x] Other compiled libraries are unchanged in what they hold
- [x] Tests: `tests/issue-9366-run-time-names.test.ts`, `tests/issue-9263-compiled-console.test.ts`, `tests/issue-8635-append-module.test.ts`
