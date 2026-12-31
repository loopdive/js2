---
id: 10728
title: "A command exchanges texts with its host as blocks"
status: done
sprint: current
created: 2026-12-31
updated: 2026-12-31
completed: 2026-12-31
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: performance
area: stdlib
language_feature: node-builtins
goal: performance
parent: 9038
depends_on: [10699, 10708]
related: [9485, 9314, 9648]
---

# #10728: Texts to and from a WASI host as blocks

## Problem

The lean `http` works on texts with one character for each byte. `storeText` and `loadText` of
`src/stdlib/system/memory.ts` moved them to and from the memory that a command shares with its host one character at a
time, each through a number: read the unit, test its place, convert it to a double and back, store a byte. In a profile
of `examples/http-server/server.cjs` on 3c7ec04cd4 (`GET /products`, 64 connections, 2026-12-31) `storeText` was the
largest function of the program: 5.9 % of all samples, where 45 % are the system's.

## Implementation Plan

- `shared/contracts/system-calls.ts`: `load_text` and `store_text`, next to `load_bytes` and `store_bytes` (#9485) and
  with the same parameters. `SystemParameter` gets the kind `text`.
- `backend/wasmgc/resources/native-system-calls.ts`: a row for the two. It finds the units with `flatString` of
  `native-text-copies.ts` (#9314) and limits the count as the row for bytes does; both take that from one function.
- `runtime/platform/wasi/text-copies.ts`: the bodies that a finished command gets, four characters at a time where its
  data is linear, one by one for GC arrays. `connectCopies` puts them in, as it does for bytes, whose loop (`copy-in-words.ts`) they share.
- `stdlib/system/memory.ts`: the two loops go away, and with them `store`, which nothing else calls.

### Acceptance criteria

- Every length, the last byte of the memory, nothing written beside the text, on both backends.
- The server takes less time of its own for each request; cold start and memory stay.
- One place that limits the count of a copy.

## Result

`examples/http-server/server.cjs`, `GET /products`, one core for the server, 64 connections, medians on 2026-12-31 on a
cloud box with four cores ("before" is a build of 3c7ec04cd4). Its own time is what the server spends outside of the
system for one request; the requests a second scatter by a third on this box, the server's own time much less.

| | before | blocks | Node 24.24 |
| --- | --- | --- | --- |
| own time per request, 6 rounds | 10.6 µs (best 9.0) | 8.8 µs (best 7.9) | |
| own time per request, 4 rounds | 9.5 µs (best 9.2) | 7.9 µs (best 7.5) | 10.2 µs (best 8.7) |
| CPU time per request, 4 rounds | 19.2 µs | 18.4 µs | 17.3 µs |
| requests a second, 4 rounds | 52,000 | 54,100 | 57,600 |
| first answer | 9.4 ms | 9.4 ms | 39.4 ms |
| memory | 12 MB | 13 MB | 71 MB |

Tried and left out: a collection after 16 MB instead of 4 MB of new objects changes nothing that can be measured. The
same program built with `--native-profile-generate` and `--native-profile-use` needs 6.3 µs of its own and answers
63,200 requests a second, more than Node, but clang takes 14 minutes for it: a matter for its own issue.
