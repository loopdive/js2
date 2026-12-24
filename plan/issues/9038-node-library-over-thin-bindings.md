---
id: 9038
title: "Node's built-in modules: run Node's own library over a thin layer of bindings, also on WASI"
status: ready
sprint: current
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: l
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: n/a
goal: platform
related: [8802, 8549, 8920, 8918, 8983, 3337, 7172, 8987]
origin: "Project lead, 2026-12-24: Node's own JavaScript library runs over a thin layer of bindings; no module is written again by hand"
---

# #9038 — Node's own library over a thin layer of bindings

## Problem

A program that says `require("os")` gets nothing on the Prepared path. Two ways lead there: write each module again, or
compile Node's own `lib/*.js` and provide only what Node writes in C++ under it (`internalBinding(…)`). The second is
decided. It is proven for three modules: `path`, `util` and `assert` compile whole and print what Node prints
(2026-12-24, main `5d460360d` with the open changes of #8976, #8987, #9009, #9011, #9020 and #9029). #8802 holds the
census of the language gaps on the way.

Rules:

- No module and no npm package is written again by hand. What Node's JavaScript already does stays Node's.
- A binding is a file `scripts/node-lib/runtime/bindings/<name>.js`, in JavaScript over a few system operations.
- What a binding cannot do throws by name when it is **called**. It never answers something false, and it does not stop
  the module that only loads it.

## Measured: what each module still needs

Bindings that a module asks for when it loads and js2 does not have (Node 24.24.0, tree above, `missingParts` of
`scripts/node-lib/program.mts`). "Files" counts the `require`s in the JavaScript of the packages this repository installs
(development tools, so `path` and `fs` weigh more than in a server).

| module | files | lines compiled | bindings missing |
| --- | ---: | ---: | --- |
| `path`, `util`, `assert` | 608, 202, 110 | 5,829 to 12,630 | none: these run |
| `events`, `buffer`, `querystring`, `string_decoder`, `punycode` | 62, 33, 3, 5 | up to 10,401 | none: not run yet |
| `os` | 145 | 4,422 | `os`, `credentials` |
| `url` | 171 | 11,535 | `url`, `url_pattern`, `encoding_binding` |
| `timers`, `async_hooks`, `diagnostics_channel` | 8, 14 | up to 9,442 | **loop set**: `timers`, `task_queue`, `errors`, `async_wrap`, `symbols`, `async_context_frame`, `diagnostics_channel` |
| `stream` | 86 | 25,504 | loop set, `messaging`, `performance` |
| `fs` | 332 | 22,554 | loop set, `messaging`, `fs`, `blob`, `encoding_binding`, `permission` |
| `crypto` | 84 | 33,132 | loop set, `messaging`, `performance`, `crypto` (101 names) |
| `zlib` | 19 | 26,610 | loop set, `messaging`, `performance`, `zlib` |
| `readline` | 14 | 28,196 | those of `fs` and `os` |
| `vm`, `module` | 21, 124 | 4,720, 33,809 | `contextify`, `modules`, `module_wrap`: a compiler at run time |
| `net`, `http`, `https`, `dns`, `tty` | 27, 17, 14, 3, 17 | 16,218 to 57,265 | `tcp_wrap`, `pipe_wrap`, `stream_wrap`, `cares_wrap`, `uv`, `http_parser`, `crypto`, … |
| `child_process`, `worker_threads` | 68, 41 | 37,822, 29,829 | processes and threads |

The loop set is the lever: seven small bindings stand before `timers`, `stream`, `fs`, `zlib` and everything on them.

## The thin layer on WASI

Three levels, each asks only the one below:

1. Node's `lib/`, unchanged.
2. The bindings, JavaScript, the same text on every target.
3. System operations of the IR. #8920 brings the first of them (bytes to and from a file descriptor); each other row is
   one more entry in the same provider table, not a new mechanism. `standalone` has no system: there an operation
   aborts by name, or answers what a program without a system can know (`env` is empty).

| operation | asked by | WASI Preview 1 |
| --- | --- | --- |
| write, read | `fs`, `process.stdout`, `stdin` | `fd_write`, `fd_read`, `fd_pwrite`, `fd_pread` |
| open, close, sync, truncate | `fs` | `path_open`, `fd_close`, `fd_sync`, `fd_filestat_set_size` |
| stat, set times | `fs` | `path_filestat_get`, `fd_filestat_get`, `path_filestat_set_times` |
| list, make, remove, rename, link | `fs` | `fd_readdir`, `path_create_directory`, `path_unlink_file`, `path_remove_directory`, `path_rename`, `path_link`, `path_symlink`, `path_readlink` |
| directories the program was given | `fs`, `process.cwd` | `fd_prestat_get`, `fd_prestat_dir_name` |
| clocks | `timers`, `performance`, `process.hrtime` | `clock_time_get` |
| wait for a time or a descriptor | the loop | `poll_oneoff` |
| random bytes | `crypto.randomBytes`, `randomUUID` | `random_get` |
| arguments, environment, exit | `process` | `args_get`, `environ_get`, `proc_exit` |

What Preview 1 has no answer for, so the call throws an error with the name of the function:

- owners and permissions (`chmod`, `chown`, `access` beyond "exists"), file watching, `mkdtemp` of a directory not given;
- `os`: processors, memory, load, user, network interfaces. `os.platform()`, `EOL`, `endianness()` and `constants` work;
- processes, threads, opening a socket. Preview 1 can only accept on a socket it was given. `net` and `http` wait for a
  target with sockets (Preview 2) and are not part of this issue;
- `vm` and `module` need `eval` at run time and follow the decision on that.

An error number of WASI becomes Node's `code` and `errno` in one place (the `uv` binding), so `err.code === "ENOENT"`.

## Implementation Plan

Each step is its own issue and pull request; a step is done when the named modules run in the program of all three
levels, their own tests in Node's suite are counted (#8549), and a sample program prints what Node prints.

1. **What needs no new binding**: `events`, `buffer`, `querystring`, `string_decoder`, `punycode`. Compile each whole
   program, close the language gaps. Expected in the compiler, not in the layer.
2. **`os` and `url`**: five small bindings. `url` parses in C++ in Node (`parse`, `canParse`): this is the one place
   where JavaScript of our own is needed, written after the URL Standard's state machine and checked with its test
   data. If the compiler gets a `URL` of its own first (#8918), the binding calls that.
3. **The loop set**: microtasks and ticks exist in the runtime. `timers` needs one operation "next wake-up", and the
   program's main loop calls Node's `processTimers`; on WASI it sleeps in `poll_oneoff`. `setTimeout` without `require`
   stays as it is (#8917); both must share one queue. Opens `timers`, `async_hooks`, `diagnostics_channel`, `stream`.
4. **`process` from the system**: arguments, environment, `cwd`, `exit`, `stdout` (#3337, #8918, #8920). Until here the
   build fixes them (`scripts/node-lib/runtime/process.js`).
5. **`fs`**: the binding over the operations of the table. The synchronous functions first; the callback and promise
   functions call the same operation and complete in a later tick, which Node allows a program to see.
6. **`crypto`, first part**: `randomBytes`, `randomUUID`, `getRandomValues`, `createHash`, `createHmac`, `timingSafeEqual`.
   Everything else throws by name.

**Compile time** is the second front. Whole programs with `path`, `util`, `assert` compile in 160, 343 and 425 seconds,
and every program pays again for the same library. Two parts: the quadratic searches (#8976, #9009 took `util` from over 12
minutes to under 6), then the library compiled once and linked, as the harness of the official tests is today.
Without the second part `fs` (22,554 lines) is not usable in daily work, so it comes before step 5.

**A program pays only for what it asks**: an unused module adds no byte, which the runner's byte comparison shows.

Target structure: level 2 stays in `scripts/node-lib/runtime/bindings/`, one file per binding; level 3 is one provider
table beside #8920's operation, for both backends. When a program outside the test runner may use the library, the
folder moves to `src/` in its own pull request.

Acceptance:

- Steps 1 to 5 done: their modules' sample programs agree with Node on `standalone` (without system calls) and on `wasi`
  in Wasmtime.
- No file of Node's `lib/` is changed; stand-ins in `runtime/lib/` are listed with a reason in #8802, and none is added
  for a module's logic.
- Code quality: a binding holds no logic that Node's JavaScript has; no target-specific branch above level 3.
