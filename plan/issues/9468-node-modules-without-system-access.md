---
id: 9468
title: "`events`, `stream`, `assert`, `url`, `buffer` and others of Node in a program"
status: done
sprint: current
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: stdlib
language_feature: node-builtins
goal: npm-library-support
parent: 9038
depends_on: [9439]
related: [9227, 9405]
---

# #9468: the modules of Node that ask nothing of the system

## Problem

A program can import `path`, `util` and `process` of Node (#9227, #9439). 39 of Node's public modules load with js2's
bindings (2026-12-25, main 488f8d0f6d); those that ask nothing of the system can ship as they are.

## Implementation Plan

- `shipped-modules.ts`: add `assert`, `assert/strict`, `buffer`, `constants`, `diagnostics_channel`, `events`,
  `punycode`, `querystring`, `stream`, `stream/promises`, `string_decoder`, `sys`, `url`, `util/types`.
- `library-text.ts`: name the modules that their functions load at the first use, in the two tables that are there
  (`FIRST_USE`, `FIRST_USE_OF`). They are found by trying each member alone.
- `build-node-library.mts`: look for js2's stand-ins in a program with each single module. Looked for in all modules at
  once, the stand-in of `internal/url` is not found, because `url` itself needs Node's file.
- A stand-in for `internal/blob`: js2 has no store for the bytes of a `Blob`.
- `library-file.ts`: `path` is left out where Node asks it only for the name of its own program (`SETTLED`).
- The three tests that compile Node's library in a process of their own share one helper.

- `cut-files.ts`: a program that takes `EventEmitter` of `events` takes the module itself, with `EventEmitter.once`.

Acceptance: a program with each module prints what it prints in Node, but for what is listed as not there; each member alone in its cut library does what it
does in the whole one; no call of the npm corpus is lost. Quality: no new mechanism, tables and one helper only.

## Result

Lines of Node's library in a program: 8,400 with `events` whole (14,900 without the change of the generator), 8,416 with
`util.inspect` (10,164 before: every one had `path` for the word "node" in the text of a warning). The compiler's package holds
0.96 MB of Node's text, 0.90 MB before: `scripts/node-lib/without-comments.mts` leaves out the comments (1.23 MB with them). All 376
files of Node's `lib/` have the same tokens with and without.

Each of the 358 members of the new modules, alone in its cut library, answers 23 argument lists as in the whole library,
in Node. This found `string_decoder` without `internal/url` and `events.listenerCount` without `internal/event_target`.
It does not see a function's own members, nor what the whole library lacks too.

A review with fresh context ran 80 programs on the cut library in Node. It found `EventEmitter.once` cut away,
`Transform.from` and a throwing subscriber of `diagnostics_channel` without their module, a comparison that stopped at
an object with an `href`, and a message that lost an `ArrayBuffer`. All are fixed and are tests.

On js2 five programs print what Node prints with `--no-deprecation`: with `assert`, `buffer`, `events`, `stream`, and one
with `url`, `querystring`, `string_decoder` and `punycode`. Each compiles in 110 to 220 s, three at a time on 4 cores
(2026-12-25), most of it for `inspect`, which every error with a code brings.

In the npm corpus (10 packages that ask for one of these modules, or did well before) no call is lost and lru-cache is
new. **A package that asks for them takes longer to compile, because it now holds them:** papaparse (`stream`) 177 s
instead of 33 s, js-md5 (`buffer`) 85 s instead of 11 s, two compiles at once. A CPU profile shows no single cause: the
time grows with the lines, about 9 ms each. A stand-in for `internal/blob` took 3,600 of 27,200 lines from a program with
`Duplex`, leaving out `path` 1,700 from nearly every one. The corpus waits 600 s for a package now, 180 s before.

**Words in Node's texts no longer bring js2's own web classes** (after the merge of main 954f8c6c3a, which has them,
#9351, and timers of the embedder, #9257). The library passes the global object on, so `'AbortSignal'` in an error's text
counted as a read of that global: a program with `util.inspect` held 15 libraries of the realm, imported three functions
of its host and could not start without them. What Node's library reads of the global object it names itself
(`demandedLibraries`), and only its timers and `Atomics.waitAsync` leave the host something to run (`compile.ts`). That
program is 0.23 MB now and imports nothing (2.68 MB before), and compiles in 60 s instead of 86 s.

**A program with seven of the modules at once does not compile in 4.5 GB** (`assert`, `events`, `buffer`, `querystring`,
`stream`, `string_decoder`, `url`; out of memory after 304 s). With the compiler's self-checks it stops before, because a
root of the prepared data has more than 2^24 nodes (the `Set` of `firstMutablePart`; #9321 was the same elsewhere).

Not there:

- `async_hooks`: `AsyncLocalStorage` needs the reactions of a promise to run in the context of their `then`, which js2
  does not do yet. A program would read no store after an `await`.
- `Blob`, `File`, `transcode` (`buffer`), `URLPattern` and hosts beyond ASCII (`url`): js2's bindings lack them.
- The text of a failed `assert(x)` names the values, not the source line.
- An npm package that is installed as `events`, `buffer` or `url` comes before Node's module, as in a bundler and for
  `path` before; `node:events` is always Node's.
- `Readable.toWeb` and the like need streams of the web.
- `fs`, `net`, `http`, `timers`, `os`, `readline`: they need the system or the event loop, which a program without a host
  does not have. Their bindings go to WASI.
- A global `Buffer` or `URL` that a program does not import.
