---
id: 9298
title: "The globals of a web page on the IR path: window, fetch, localStorage, events"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir, runtime
goal: ir-full-coverage
sprint: current
related: [8016, 9168, 9177]
---

# #9298 — `window`, `localStorage`, `fetch`, `new Event(…)`

## Problem

With #9168 a program on the IR path has the page's `document` and nothing else of the page. The project lead asked for
web page code on this path (2026-12-25).

## Implementation Plan

- **One mechanism for all globals.** The program's library reads each global the program names once, when it starts, as
  a member of the page's `window` (object 1 of `page-abi.ts`), so `document` is no special case any more and the
  request `open` goes. `page-program.ts` finds the names: declared by the page's library, not a global of the realm,
  and an object or a function. A number such as a bare `innerWidth` changes, so it is not one of them; `window.innerWidth`
  works.
- A function of the page may be a class: `new`, a call and `instanceof` each are a request.
- **Values:** promises of the page become promises of the program. Plain records, such as parsed JSON, are copied.
  Errors keep name and message, `ArrayBuffer` and `Uint8Array` their bytes.
- **Who gets what** (`page-host.ts`): a program whose `domRoot` is a document reaches all of its window. One that lives
  in an element gets the classes of events, nodes and observers, sizes and times; what stores data or reaches the
  network only if the embedder gives it: `buildCompiledImports(result, {}, { domRoot, pageGlobals: { fetch, localStorage } })`.
- **Handlers during the start** (`module-boundary.ts`, #8016): with `deferTopLevelInit` the page's calls are open as
  soon as start-up runs. Without it there is no instance to call yet, and the error says so.
- A program that asks with `typeof window` first runs without a page, so it gets no import for it, unless it is
  compiled with `platform: "web"` or reads another global of the page without asking. This is new for `document` too.
- A name that a script of the program declares or assigns is the program's, also where the checker joins it with the
  page's (`class Node {}`).
- A global that cannot be read, such as `localStorage` of a page without an origin, throws where the program uses it.
- **Size:** promises, bytes and `instanceof` bring much of the realm along (61, 150 and 38 KB), so the library has
  them only where the program's names or text call for them.
- **Said, not silent:** a program without a page because it only asks with `typeof`, an assignment to a page's global,
  a bare `innerWidth` and `globalThis.document` each get a warning that names the way that works.
- **Reuse:** `name-reads.ts` holds the two questions about a name that #9177 asks as well; its copy goes when both are
  on main.

## With the IR path as the default (#9177)

- What a program gets from its page is no longer refused by `program-needs.ts`. What stays refused, by name: a class that
  extends one of the page, a member of the class itself (`URL.createObjectURL`), `globalThis.document` and a bare
  `innerWidth`. With `ir: true` such code compiles and fails where it runs.
- `performance` brings no page: programs without one measure time too. It waits for the clock of #9257.

## Limits

- Bare globals that hold a number or text (`innerWidth`, `scrollY`, `name`): write `window.innerWidth`.
- Members of a class itself, such as `URL.createObjectURL`, and subclasses such as `extends HTMLElement`.
- `Uint8Array` and `ArrayBuffer` are copied both ways around a call, so `crypto.getRandomValues` fills the program's
  array. Other typed arrays throw. Records are copies: what a listener changes in `event.detail` is lost.
- An object of the page is not iterable (`for (const entry of new URLSearchParams(…))`), except for the lists of nodes.
- `pageGlobals` can only have names that the DOM library declares.
- A property the program invents on `window` stays in the program.
- A promise of the program that is handed to the page arrives as an empty record.
- Each request to the page that answers an object keeps that object as long as the instance (#9168).

## Acceptance criteria

- Events, `instanceof`, storage, window size and listeners, `fetch` with JSON, bytes and errors, on both backends.
- A program that only uses `document` stays about as small as before.
- Quality: no second mechanism for globals and no second table of names.

## Result

`tests/issue-9298-page-globals.test.ts` on both backends; the tests of #9168 pass. A program with one
`document.body.click()` takes 224 KB on WasmGC and 314 KB on linear memory (216 and 303 KB before), and compiles as
fast.

An independent review found twelve points; all are fixed or named under Limits.
