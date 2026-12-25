---
id: 9405
title: "A program on Node's modules has files, connections and HTTP/1 within itself"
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
goal: npm-library-support
parent: 9038
depends_on: [9318, 9319]
related: [8549, 8635, 8802, 9327]
---

# #9405: Files, connections and HTTP/1 of a program on Node's modules

## Problem

Of 2,776 of Node's own tests outside `fs`, `net` and `dgram`, over 420 stopped at `http`, about 110 at `cluster` (which
Node's `net` loads) and 71 at UDP. Of the 276 tests of `fs`, 106 passed, since the file system of #9318 is empty and cannot
be written to. (Counted 2026-12-25 with the programs of the runner in Node 24.22.3 on js2's bindings.)

A standalone js2 program has no system. Most of these tests need none: they write a file and read it again, or talk to a
server that they started themselves.

## Implementation Plan

All of it is bindings (`scripts/node-lib/runtime/bindings/`) under Node's own unchanged `lib/`.

- **Files** (`fs/files.js`): a tree in memory that behaves as Linux's `tmpfs` does, for the user root. `fs.js` and
  `fs_dir.js` map Node's calls to it; `fs/answers.js` is the one place that turns an outcome into a value, a promise or a
  callback; `fs/watching.js` is `fs.watch` and `fs.watchFile`.
- **Connections** (`net/connection.js`): the two ends of a stream within the program. `tcp_wrap.js` and `pipe_wrap.js` add
  addresses to it, `udp_wrap.js` sends datagrams; `net/ports.js` says who has which port, for both protocols.
  `cares_wrap.js` knows `localhost`. `handle_wrap.js` is what they share: the program goes on while one is open.
- **HTTP/1** (`http_parser.js` on `http/`): a parser as strict as llhttp 9.4, a state per step, split by request line,
  fields and body. Node's file gives it to `http` as before.
- **Loop** (`timers.js`): a timer the program does not wait for still becomes due while a connection is open; completions
  run one at a time, so that a chain of them does not end the program early.
- **Runner**: a test finds its own files and the fixtures it names in its file system (`given-files.mts`), and may load
  modules under `internal/` where its flags say `--expose-internals`.
- **Library**: a binding brings the bindings that it asks for itself; `cluster` is always the one of a first process.

Acceptance: the same steps on files give the same outcomes as on Linux; the parser says what Node's parser says, whole
and in pieces; a program without these modules stays as it is but for a few
members of `process`; one helper per concern, no state outside a program.

## Result

In Node 24.22.3 on js2's bindings, tests that pass (Node 24.24.0's own, 2026-12-25):

| tests of | before | now | of |
| --- | --- | --- | --- |
| `fs` | 106 | 199 | 276 |
| `net`, `dgram` | 84 | 196 | 242 |
| `http` | 0 | 375 | 417 |

On js2 itself, the sample of 150 files (seed 8549, 138 in scope, 2026-12-25): **35 pass, before 15**; 39 fail, 64 miss a
module (`module` 15, `crypto` 11, `http2` 10, `vm` 8). 9 of the failures are HTTP tests that end where js2 lacks
`Date.prototype.toUTCString` (#9406); with that method they pass, which makes 44. This measurement was on a tree that also had tagged templates (PR 9005).

- **Parser against Node's own**: 60,000 messages, whole and split, with random changes and leniencies: 35 differ. In most of these
  the other one of two errors is named or its place is off by a few bytes; four are a line end before the host of a
  `CONNECT`, which Node takes for a request of HTTP/0.9 and this parser refuses. (160 more differ only in `bytesParsed` of
  an error at the end of a connection, which Node leaves unset.)
- `tests/issue-9405-node-files-connections-http.test.ts` runs 63 steps on Linux's files and on these, and holds what Node's
  parser said of 16 messages.
- **Programs without these modules**: the shipped `path` library has 128 characters more (`process.getuid` and its like,
  the file mask), a compiled program that imports `join` 256 bytes more (1,801,243).
- A review with fresh context found 16 points, among them a connection lost when the server closed at once, `rmdir('link/')`
  that removed what the link leads to, a body read after a 204, and quadratic time for blanks in a header. All are fixed;
  the ones on files, connections and messages have a test each.

Not there, on purpose: files and connections end with the program and nothing outside sees them; the user is root, so
no permission is refused; no other host answers; no other process (`process.execPath`) and no `http2`, `https`, `tls`. Node's HTTP
server reads through its socket and not past it (`consume`), which one test can tell. `fs.cpSync` of a
directory lacks its part in C++. A file name that is no UTF-8 is not told from another such name. A binding over WASI takes the
place of these where a system is there (step 5 of #9038).
