---
id: 9168
title: "ir: true: programs that use `document` work on the element their embedder gives them"
status: done
completed: 2026-12-25
created: 2026-12-24
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
goal: ir-full-coverage
sprint: current
related: [8053, 8980, 9059, 9177, 9181, 9195]
loc-budget-allow:
  # 2026-12-25: one import line; the call itself replaces the one of the job run.
  - src/ir/from-ast.ts
  # 2026-12-25: one row of the `ImportIntent` union.
  - src/index.ts
func-budget-allow:
  # 2026-12-25: one row of the name table.
  - src/compiler/import-manifest.ts::classifyImport
---

# #9168 — web page code on the IR path

## Problem

On the IR path a program that reads `document` throws a ReferenceError. The old path has ten operations of the page
(`dom@1`, `dom-interaction@1`: `createElement`, `body`, `style`, `appendChild`, `addEventListener` and a few setters),
each an import with `externref`s, which linear memory does not have. The project lead asked for web page code on the IR
path, and for the playground, whose examples are such programs.

## Implementation Plan

- One import for the whole page, `env.__page_exchange: (f64) -> f64` (capability `page@1`). The program hands over the
  code units of a request and reads those of the reply, so it works on both backends and while the program starts, when
  the host has no exports to read from. `src/shared/contracts/page-abi.ts` is the protocol: read or write a member, call
  a method, and the arguments and the answer of a function of the program that the page calls.
- **Program side**, in JavaScript that joins the program (`src/ir-option/page-library.ts`): a class for the page's
  objects with an accessor or a method for each member name the program uses. `page-program.ts` finds those names with
  the checker, and by the names of the page's interfaces where the checker knows no type.
- **Page side** (`src/runtime/page-host.ts`): hands out numbers for objects, so the same object stays the same in the
  program, and one function per function of the program, so `removeEventListener` finds it. The program reaches the
  element that the embedder passes as `domRoot` and what is in there, shadow trees included: no window, no node outside.
  `DomSubtree` in `dom-containment.ts` answers that for every object of every request, because the page may have moved a
  node since. The members that write around the root are the ones the old path refuses.
- The call into the host is a runtime function that is replaced in the finished module, like the clock (#9195):
  `host-clock.ts` becomes the table `host-services.ts`.
- **Reuse:** recognizing the page's call and the job run is one function (`src/ir/realm/bridge-calls.ts`).

## With the IR path as the default (#9177)

- `document` is no longer among the needs that `program-needs.ts` refuses. `globalThis.document` still is.
- A program that reads `document` only behind a question such as `typeof document !== "undefined"` is compiled without a
  page and needs no import; `platform: "web"` gives it one. Otherwise many packages would stop to run on their own.
- Both checks read names through `name-reads.ts`.
- `src/runtime.ts` keeps its size: the wiring of the page is `pageBinding` in `page-host.ts`.

## Limits

- `domRoot` keeps apart programs that mean well. It does not hold a hostile one, which can add a `<script>`.
- Only `document` is there: no `window`, `localStorage`, `fetch` or `new Event(…)`. `document.createEvent` works.
- Without a `domRoot`, `document` is `undefined`, so reading from it throws a TypeError, not a ReferenceError.
- A `NodeList` or an `HTMLCollection` arrives as an array of its entries of now, not as a live list with `item`.
- A member the program names only at run time (`element[name]`) reads as `undefined`, and writing it does not reach the
  page.
- A listener must be a function; an object with `handleEvent` is copied each time, so it cannot be removed.
- The page cannot call the program before its start has ended: `button.click()` at the top level runs no handler.
- Objects handed over, such as events, stay in memory as long as the instance.
- A script that uses `document` is compiled as a module, so it runs in strict mode. A CommonJS file with it is refused.

## Acceptance criteria

- The ten operations of the old path, reading the page, events and errors work on WasmGC and on linear memory.
- A program without `document`, or with one of its own, is the same as before.
- Quality: no second table of members, and one place for host services.

## Result

`tests/issue-9168-web-page.test.ts`, 30 tests on a jsdom page, both backends. 100 elements with a text, made and
appended, take 4.5 ms (jsdom alone 0.3 ms; measured 2026-12-25 on this branch, Node 22).
