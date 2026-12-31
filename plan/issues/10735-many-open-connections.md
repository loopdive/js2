---
id: 10735
title: "A server keeps its speed beside many quiet connections"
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
area: runtime
language_feature: node-http
goal: performance
parent: 9038
related: [9434, 9648, 10699, 10728]
---

# #10735: Many open connections

## Problem

Browsers and proxies keep their connections open, so a server has hundreds of which few are active. Measured on
2026-12-31 on main (5d87f1bde9) with `examples/http-server/server.cjs` as a native program, one core, one active connection:

| quiet connections | js2 | Node 24.24 |
| ---: | ---: | ---: |
| 0 | 24,500/s | 22,100/s |
| 500 | 3,400/s | 22,800/s |

Each wait costs time for every connection, three times over:

- `net/readiness.js` makes an object and writes a subscription of 48 bytes for each socket before each `poll_oneoff`.
- `js2_poll_oneoff` copies all of them, and `poll` of the system looks at each socket.

A program also cannot have more connections than the soft limit of open files, often 1024; Node raises it when it starts.

## Implementation Plan

- `net/readiness.js`: the subscriptions stay in the shared memory from call to call. A socket that starts or stops to wait
  changes one or two of them; the program does nothing for a quiet one. The list of objects per call goes away.
- `HOST_AREA.waits`: 8,192 subscriptions and their events, only in programs that import `poll_oneoff`. Until now they lay
  in the buffer that `fd_read` fills. Beyond that number the sockets take turns, as they did beyond 816.
- `src/native/wait-for-files-c.ts`: `files_ready` answers like `poll`. On Linux, beyond 64 files, it keeps them in an epoll
  set and tells the kernel only what differs from the last call. macOS and Windows keep `poll`, and so do programs with
  WASI threads, where another thread may close a file.
- A program raises its soft limit of open files when it starts.
- WASI itself stays as it is: the program runs on every host with `poll_oneoff`.

Quality: the waiting leaves `wasi-c.ts`; the difference between threads is one macro (`PER_THREAD`) instead of a text
parameter in each place.

## Acceptance criteria

- One active connection beside 500 quiet ones is at least four times as fast as before.
- 64 active connections are not slower than before.
- `files_ready` answers like `poll` in random sequences of waiting, writing, closing and opening.

## Results

2026-12-31, main 5d87f1bde9 against this change and Node 24.24, one core, a noisy cloud machine:

| requests a second | main | this change | Node |
| --- | ---: | ---: | ---: |
| 1 active connection, 500 quiet ones (two runs) | 3,400 and 4,000 | 23,200 and 18,600 | 22,800 and 22,400 |
| 1 active connection, 3,000 quiet ones | 4,300 | 19,400 | 22,900 |
| a new connection for each request, 600 quiet ones | 2,700 to 3,700 | 19,600 to 21,600 | 19,700 to 21,800 |
| 64 active connections, no quiet ones | 40,100 | 39,800 | 61,700 |
| connections at once with a soft limit of 1,024 files | 1,018 | 1,500 (all that were tried) | |

The first answer (9.4 ms) and the memory (23 MB) are as on main. Beside 500 quiet connections a request still takes 5 to
14 µs more CPU time than without them: `js2_poll_oneoff` reads all subscriptions, which WASI hands over anew each time.
A file that epoll refuses, such as an ordinary one, among many sockets makes each wait build the set again (0.9 ms with
1,000 sockets); no program of the library waits like that for longer than one read.
