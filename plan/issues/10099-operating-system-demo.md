---
id: 10099
title: "A page like a small operating system: programs of linked modules that are edited while they run"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: medium
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: website
language_feature: modules
goal: platform
related: [9919, 9897, 10042]
---

# `/demos/operating-system/`

A terminal, files and windows. Every file is TypeScript, JavaScript or Python, and js2 compiles it in the browser to a
module of its own. An edit costs one file; the page links it with the rest and swaps it into the program that runs.
Behind that, as in a JavaScript engine, js2 compiles the whole program as one module, swaps that in, and keeps it, so
that the next start compiles nothing. The kept module can be shipped as one HTML file without js2.

## Implementation Plan

All in `website/demos/operating-system/`, an entry of the playground's Vite build because its workers hold the compiler:

- `linker.ts` and `crossing.ts` make the sources that js2 compiles: a file with stand-ins for those it imports (linked),
  or all files with walls between them (optimized). `src/isolate/parse-file.ts` reads imports and exports.
- `instance.ts` links modules over the import that `page-abi.ts` describes and answers one question on it, the call of
  the door. The door is given out once, before any code of the visitor's files runs.
- `process.ts` runs a program in a worker. A program with pictures hands its state over with each one, so any other
  build of it can go on. `permissions.ts`: each file has its own, by the caller and not by the program.
- `builder.ts` and `compile-worker.ts`: one worker for quick builds, one for optimized ones. `storage.ts` keeps both
  under a digest of the sources and the compiler's address.
- `kernel.ts` starts, swaps and ends programs; `shell.ts`, `terminal.ts`, `files-view.ts`, `shipping.ts`, `page.ts`.
- In the compiler, `src/ir-option/page-program.ts`: a program that uses only page functions for plain values, here
  `prompt`, gets no code for objects of a page. Names and `instanceof` in it had pulled that in.
- Reused, not copied: `parseFile`, `pageExchange`, `splitValueBridge`, the snippets' Monaco editor (which gains
  `onChange` and `dispose`), `partsOf` of `page-names.ts` and the shared page styles.

`src/compiler/artifact-hash.ts` takes `node:crypto` by its namespace. Since the older compiler left main, the website's
build stopped at the missing `createHash`; #9916 has the same line.

## Acceptance criteria

- A program gives the same output linked and optimized; what crosses between files is a copy in both.
- A file cannot do more than it is allowed in either form, also if the program that uses it can.
- An edit of one file compiles that file only, and a program with pictures goes on where it was. If the new version
  fails, the version before goes on.
- After a reload an unchanged program starts without compiling. The shipped file runs when opened from a disk.
- The page says what is isolated by WebAssembly, what only by js2, and what not.
- Code quality: one module for each concern, no second parser and no second way to call the compiler.

## Result

Measured 2026-12-27 in a cloud container with 4 cores.

| `bin/donut.ts`, 1 program of 2 files | linked    | optimized |
| ------------------------------------ | --------- | --------- |
| per picture, Node 22, median         | 89.6 ms   | 1.3 ms    |
| per picture, Chromium, median of 15  | 93.1 ms   | 2.1 ms    |
| compile, Chromium                    | 1.0 to 1.5 s per file | 2.3 to 2.9 s |

The same file as plain JavaScript in Node takes 1.3 ms per picture. A picture needs about 8,200 calls of the
other file, so one call between linked modules costs 11 µs, and modules that call each other less are less behind.

From the click on an edit to its first picture: 1.3 s, where only the edited file was compiled. The reduction in
`page-program.ts` brought a file from 5 to 7 s and 710 kB down to about 2 s and 314 kB in Node.

`tests/issue-10099-isolated-files.test.ts` tries to get at the door by the global object, by code from a text and by
changing built-ins and prototypes; each fails in both forms. Files cannot name `globalThis`, which those of an optimized
program would share. This is no proof that nothing else works.

Limits: files import functions by name; Python files import no others; reading is for all files or none, and programs write in `home/` only; `Date` and
timers do not work in programs, `now` does. A file without a permission could still measure time by counting.
