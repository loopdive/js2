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
  element that the embedder passes as `domRoot` and what is in there: no window, no node outside. The rule about members
  that write outside the root is the one of `dom-containment.ts`, which is a function now.
- The call into the host is a runtime function that is replaced in the finished module, like the clock (#9195):
  `host-clock.ts` becomes the table `host-services.ts`.
- **Reuse:** recognizing the page's call and the job run is one function (`src/ir/realm/bridge-calls.ts`).

## Limits

- Only `document` is there: no `window`, `localStorage`, `fetch` or `new Event(…)`. `document.createEvent` works.
- A `NodeList` or an `HTMLCollection` arrives as an array of its entries of now, not as a live list.
- A member the program names only at run time (`element[name]`) is `undefined`.
- A script that uses `document` is compiled as a module, so it runs in strict mode.

## Acceptance criteria

- The ten operations of the old path, reading the page, events and errors work on WasmGC and on linear memory.
- A program without `document`, or with one of its own, is the same as before.
- Quality: no second table of members, and one place for host services.

## Result

`tests/issue-9168-web-page.test.ts`, 16 tests on a jsdom page, both backends. 100 elements with a text, made and
appended, take 3.7 ms (jsdom alone 0.3 ms; measured 2026-12-25 on this branch, Node 22).
