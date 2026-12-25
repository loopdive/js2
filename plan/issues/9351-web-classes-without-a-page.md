---
id: 9351
title: "The web platform's classes on the IR path: URL, Headers, Request, Response, FormData, Blob, streams, events"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: high
task_type: feature
area: runtime
goal: npm-library-support
sprint: current
depends_on: [9339, 9350]
related: [9157, 9298, 9339, 9350]
---

# #9351 — the web platform's classes without a page

## Problem

hono, axios and most packages for servers and workers use `URL`, `Headers`, `Request`, `Response`, `FormData`, `Blob`,
`ReadableStream`, `AbortController`, `EventTarget` and `DOMException`. Node and every worker runtime have them; js2 on the
IR path had none. On 2026-12-25 this stopped most of hono's own test files (58 of 324 tests passed on the npm page) and
part of axios's.

## Implementation Plan

One library in JavaScript, joined to a program like the timers (#8917) and `TextDecoder` (#9339): only the parts whose
globals the program names, with the parts those are built from.

- `src/stdlib/web/`: one module per standard or concept (URL parsing, search parameters, headers, events, abort signals,
  streams, blobs, form data, bodies, request, response, digests).
- `src/compiler/realm-library-supply.ts`: a supply names those it `uses`; naming one demands them too.
- `src/compiler/web-library.ts`: the table of parts. The parts a program needs become one module, so they share functions.
- `src/compiler/global-libraries.ts`: `RUNS_LATER` follows from `uses` instead of a second list of names. The timer
  supplies move to `timer-libraries.ts`, which the web parts need.
- `src/ir/realm-library/demand.ts`: a property named like a global (`api.Response`) demands its library only if the
  receiver is the global object or the program holds the global object as a value.
- `src/ir/classes/prepared-class-refusals.ts`: `class X extends Request` is a class like any other when a library of the
  program defines `Request`.
- UTF-8 comes from `src/stdlib/encoding/utf8.ts` (#9339).

Acceptance criteria: the same program gives the same answers in Node and compiled
(`tests/issue-9351-web-classes.test.ts`); a program that names none of the classes does
not change (one that names one in a comment only may keep another choice of when it runs, as before); no second UTF-8 coder
and no second list of the globals that defer work.

## Limits

- No network: there is no `fetch`, and a `Request` only keeps its settings.
- `ReadableStream` has the default reader only; no byte streams, no `pipeTo` or `pipeThrough`, no `WritableStream`.
- `crypto.subtle` knows SHA-1, SHA-256 and HMAC, and `importKey` ignores a `length`. `crypto.getRandomValues` and
  `randomUUID` are not defined, so that a program can test for them: there is no source of random bytes yet.
- `AbortSignal.timeout` keeps the program waiting for its timer; in Node it does not.
- The signal of `AbortSignal.any` stays reachable as long as its sources. An iterator of `Headers` does not see what
  changes after it was made. `FormData.append(name, undefined)` takes no notice of a missing third argument.
- The rules of UTS 46 for joiners and combining marks are not checked.
- A domain with letters outside ASCII that `normalize` may change throws: the realm has no Unicode tables yet.
- `URL.createObjectURL` is missing.
- Error texts differ from Node's in places.
- Compiling a program with `Request` or `Response` takes about a minute (2026-12-25).
