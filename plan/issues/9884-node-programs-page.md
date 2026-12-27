---
id: 9884
title: "A page that runs three ordinary Node programs beside Node"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: medium
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: feature
area: website
language_feature: node-builtins
goal: platform
related: [9294, 9340, 9511, 9576, 9604, 9689, 9701]
---

# `/demos/node/`

js2 compiles programs over `node:http`, `node:fs`, `node:crypto`, `node:zlib` and `node:stream`, and nothing on the website
shows it. The page runs three such programs in the browser, with what Node prints beside them and times of both.

## Implementation Plan

- `website/public/demos/node/program/`: a JSON API, a tool that reports on a folder, and a stream through gzip and SHA-256.
  Node runs the same files.
- `website/public/shared/system.js`: the calls of WASI 0.1 on files and clients in memory. A server blocks in `poll_oneoff`, and
  a worker without shared memory cannot sleep, so all requests are given at the start and the program ends after the last.
- `scripts/node-demo/`: `build.mts` compiles, asks Node and writes `index.json`; `figures.mts` measures.
- The modules are committed as `.wasm.gz` (4 MB rather than 26 MB); the page unpacks them with `DecompressionStream`.
- `choice` moves from the page `/demos/edge/` to `shared/demo.js`, as both pages choose a program.

Acceptance criteria:

- [x] The modules print what Node prints, and Node unpacks what the module packs: `tests/issue-9884-node-demo.test.ts`.
- [x] A visitor can change requests and files.
- [x] Every figure comes from a run, also where js2 is slower.
- [x] Quality: one copy of the shared parts; `/demos/edge/` works as before.

## Result

Node 25.9.0, median of 5 processes, 2026-12-26, a cloud machine with 4 cores, Node / js2 in ms:

| Program | gzip, kB | Small | Large |
| --- | --- | --- | --- |
| HTTP server (Wasmtime 46) | 791 | first answer 60.6 / 69.1 | one request 0.081 / 0.66 |
| Report on a folder (V8) | 1,278 | 3 files 50.9 / 404 | 4,000 files 347 / 6,600 |
| Compress and hash (V8) | 2,025 | 14 kB 51.5 / 595 | 1 MB 63.4 / 3,180 |

## Left open

- Wasmtime 47 removed `-S preview2=n,tcplisten=`, the only way it had to hand a socket to a module of WASI 0.1, so that no
  current Wasmtime runs the server. The component for WASI 0.3 (#9442) has no sockets yet.
- Wasmtime 50 needs more than 15 GB to compile `pack.wasm` (13.7 MB, of which 9.4 MB are initial values of globals), so that it
  was measured in V8 only. The report on 4,000 files takes 24.8 s there, against 6.6 s in V8.
- Compiling takes 2 to 5 minutes, so the page has stored builds. #9294 leaves commands of WASI out.

`tests/issue-9340.test.ts` was red on main: five pages declared `dark` instead of `light dark`. They are corrected here.

## In the playground

The three programs are examples there too (`?example=node/server.js`), with what they get as files of their own.
`website/playground/node-programs.ts` loads them from this page and runs its modules in its worker, so there is one copy of each. A
changed program is refused with the reason: compiling it in a tab takes minutes and gigabytes. Once commands of WASI can stand on the
stored library of Node (#9294 leaves them out), the example can be compiled like any other and that file goes.
