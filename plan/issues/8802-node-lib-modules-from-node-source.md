---
id: 8802
title: "Node's own lib/*.js as the source of node: modules: census, loader, bindings, and the runner on top"
status: done
created: 2026-12-23
updated: 2026-12-23
completed: 2026-12-23
priority: high
feasibility: hard
reasoning_effort: high
task_type: infrastructure
area: testing
language_feature: node-builtin-modules
goal: node-compatibility
sprint: current
horizon: l
es_edition: n/a
related: [1575, 4567, 4568, 4570, 4572, 7842, 8167, 8549, 8573]
origin: "2026-12-23: every one of Node's own tests fails because assert, path, util, events, fs are missing"
---
# #8802 — Node's own lib/*.js as the source of node: modules

## Problem

The runner of #8549 passes 0 of 138 in-scope files because no Node module
exists. The agreed way is to compile Node's own `lib/*.js` (v24.24.0, the
runner's pinned checkout) with js2's bindings in place of `internalBinding`, not
to write imitations. Two things were unknown: what the Prepared path refuses in
those files, and how a `require('path')` reaches them.

## Implementation Plan

### Measurements before code

On main `00ae084be9`, 2026-12-23:

- `path` alone loads 8 files with 5,829 lines, 87 primordials and 5 bindings.
  `assert` loads 48 files with 29,447 lines. All modules: "Closures" below.
- The Prepared path has no CommonJS loader (#8573), refuses a class in a program
  of more than one source (#7842), and takes a bare `path` for an unknown name.
- js2 runs a script that consists of nested function expressions, which is all
  that Node's own wrapper needs.

### Target structure

A CommonJS program becomes **one sloppy script**: each file unmodified, in the
function Node wraps it in, behind a small loader. `scripts/node-lib/`:

| file | owns |
| --- | --- |
| `lib-source.mts` | what one file of `lib/` takes from its wrapper's parameters, and the load closure |
| `primordials.mts` | the generated `primordials` (temporary) |
| `program.mts` | Node's modules as one expression, and what a module lacks |
| `commonjs.mts` | a program's own files in front of that |
| `runtime/loader.js`, `commonjs.js`, `process.js` | the parts of Node's loaders and of `process` that these programs need |
| `runtime/bindings/*.js` | js2's side of `internalBinding(name)` |
| `variants.mts`, `census.mts`, `census-report.mts` | the census |

Reused: the pool, options and refusal text of `scripts/ir-census`, the checkout,
resolver and verdicts of `scripts/node-tests`. Nothing of Node's is vendored.

`primordials` is generated from exactly the names that the program's files
destructure. A name Node makes by copying a property is spelled out
(`primordials.StringPrototypeSlice = uncurryThis(String.prototype.slice)`), an
`…Apply` only for Node's ten `varargsMethods`; what
Node writes by hand (`SafeMap`, `makeSafe`) is its own text. It goes away when
js2 runs `lib/internal/per_context/primordials.js` whole.

### Acceptance criteria

- No file of Node is changed, and no module is imitated.
- **Nothing is missing silently.** A module, binding, binding member or `process`
  method that is not there throws by name, and is recorded, so that a program
  that catches the error still ends with one. A member of a binding or of
  `process`, or an option, that js2 does not know at all stops the build.
- A module counts as provided only when everything it loads is known and there,
  and it does load. `process` never does: the object here serves Node's own
  modules only.
- The runner's verdict rules do not change.
- Quality: no second pool, resolver or wrapper; no change under `src/`.

## Closures

Files that run when the module loads (Node's `internal/bootstrap/realm` left out:
`runtime/loader.js` stands for it). "js2 lacks" names the bindings without a file
in `runtime/bindings/`, or counts them above eight, and says what else keeps a
module from being provided. Provided are `buffer`, `constants`, `events`, `path`,
`path/posix`, `path/win32`, `querystring`, `string_decoder` and `util/types`.

| module | files | lines | primordials | bindings | js2 lacks |
| --- | ---: | ---: | ---: | ---: | --- |
| `assert` | 48 | 29447 | 216 | 24 | 16 |
| `assert/strict` | 49 | 29450 | 216 | 24 | 16 |
| `async_hooks` | 9 | 5082 | 86 | 10 | `errors`, `async_wrap`, `task_queue`, `symbols`, `async_context_frame` |
| `buffer` | 11 | 9667 | 178 | 8 |  |
| `child_process` | 70 | 40644 | 215 | 32 | 24 |
| `cluster` | ≥ 1 | ≥ 29 | ≥ 1 | ≥ 0 | closure unknown: it requires a computed name |
| `console` | 17 | 11529 | 188 | 11 | `trace_events`, `errors`, `diagnostics_channel` |
| `constants` | 1 | 41 | 2 | 1 |  |
| `crypto` | 74 | 38142 | 218 | 22 | 14 |
| `dgram` | 18 | 13569 | 189 | 16 | `udp_wrap`, `uv`, `fs`, `errors`, `async_wrap`, `task_queue`, `symbols`, `diagnostics_channel` |
| `diagnostics_channel` | 7 | 4541 | 91 | 7 | `errors`, `diagnostics_channel` |
| `dns` | 28 | 15104 | 185 | 18 | 10 |
| `dns/promises` | 28 | 15029 | 185 | 18 | 10 |
| `domain` | 13 | 9758 | 174 | 11 | `errors`, `async_wrap`, `task_queue`, `symbols`, `async_context_frame` |
| `events` | 9 | 8183 | 171 | 6 |  |
| `fs` | 40 | 26939 | 212 | 24 | 16 |
| `fs/promises` | 54 | 35076 | 220 | 29 | 21 |
| `http` | 72 | 42309 | 212 | 28 | 20 |
| `http2` | 124 | 74344 | 238 | 40 | 32 |
| `https` | 103 | 60087 | 228 | 34 | 26 |
| `inspector` | 68 | 34054 | 223 | 25 | 17 |
| `inspector/promises` | 69 | 34066 | 223 | 25 | 17 |
| `module` | 59 | 36832 | 224 | 29 | 21 |
| `net` | 56 | 30094 | 202 | 24 | 16 |
| `os` | 7 | 4422 | 86 | 7 | `credentials`, `os` |
| `path` | 8 | 5829 | 87 | 5 |  |
| `path/posix` | 9 | 5832 | 87 | 5 |  |
| `path/win32` | 9 | 5832 | 87 | 5 |  |
| `perf_hooks` | 38 | 20319 | 195 | 17 | 9 |
| `process` | 1 | 4 | 0 | 0 | the `process` of a program: never provided |
| `punycode` | 1 | 455 | 0 | 1 | throws while it loads: `isInsideNodeModules` of the binding `util` |
| `querystring` | 13 | 10401 | 180 | 8 |  |
| `quic` | 95 | 60349 | 237 | 35 | 27 |
| `readline` | 53 | 32581 | 218 | 26 | 18 |
| `readline/promises` | 51 | 31957 | 218 | 26 | 18 |
| `repl` | 72 | 42829 | 234 | 29 | 23 |
| `sea` | 38 | 22381 | 209 | 23 | 15 |
| `sqlite` | 1 | 3 | 0 | 1 | `sqlite` |
| `stream` | 47 | 24390 | 199 | 17 | 9 |
| `stream/consumers` | 38 | 22388 | 209 | 22 | 14 |
| `stream/iter` | 50 | 27881 | 212 | 18 | 10 |
| `stream/promises` | 47 | 24390 | 199 | 17 | 9 |
| `stream/web` | 63 | 35679 | 213 | 21 | 13 |
| `string_decoder` | 12 | 9813 | 178 | 8 |  |
| `sys` | 16 | 11347 | 182 | 9 | `trace_events` |
| `test` | 131 | 74865 | 265 | 46 | 38 |
| `test/reporters` | 1 | 61 | 2 | 0 |  |
| `timers` | 15 | 9442 | 168 | 13 | `timers`, `task_queue`, `errors`, `async_wrap`, `symbols`, `trace_events`, `async_context_frame` |
| `timers/promises` | 16 | 9678 | 171 | 13 | `timers`, `task_queue`, `errors`, `async_wrap`, `symbols`, `trace_events`, `async_context_frame` |
| `tls` | 94 | 52921 | 227 | 33 | 25 |
| `trace_events` | 61 | 32355 | 220 | 22 | 14 |
| `tty` | 58 | 30545 | 203 | 25 | 17 |
| `url` | 23 | 18174 | 200 | 16 | `url_pattern`, `encoding_binding`, `url`, `errors`, `process_methods`, `diagnostics_channel`, `symbols`, `messaging` |
| `util` | 15 | 11316 | 182 | 9 | `trace_events` |
| `util/types` | 2 | 123 | 3 | 1 |  |
| `v8` | 60 | 32586 | 220 | 27 | 19 |
| `vm` | 8 | 4720 | 87 | 7 | `contextify`, `symbols` |
| `wasi` | 7 | 4239 | 86 | 5 | throws while it loads: `process.emitWarning` |
| `worker_threads` | 62 | 32651 | 221 | 23 | 15 |
| `zlib` | 48 | 25496 | 200 | 18 | 10 |
| `zlib/iter` | 14 | 10615 | 183 | 9 | `zlib` |

## Census

`npx tsx scripts/node-lib/census.mts` over the closures of `assert`, `path`,
`util`, `events`, `url`, `querystring` and `buffer`, main `09b167e2e0`,
2026-12-23 (`00ae084be9` gave the same table). Each file is compiled alone in
Node's wrapper and never run, so this shows compile gaps only. The last column compiles the file with one function
kept at a time; `?` means that the top-level code alone is already refused.

| file | lines | status | first blocker | functions that compile alone |
| --- | ---: | --- | --- | ---: |
| `assert` | 943 | refused | complete synchronous numeric or Boolean function declarations are required | ? / 34 |
| `internal/errors` | 1999 | refused | class SystemError is read before its definition may have run (`SystemError`, its TDZ: #7842) | ? / 84 |
| `internal/assert` | 22 | aborts when it loads | ir/from-ast: identifier "error" is not in scope in <module-init>__closure_1__closure_2 | 2 / 3 |
| `internal/assert/assertion_error` | 422 | aborts when it loads | ir/from-ast: direct call to "ObjectAssign" has no exact AST-site plan in <module-init>__closure_2__closure_3 | 3 / 11 |
| `internal/util` | 995 | refused | class WeakReference has a field, which the Prepared path does not define yet | ? / 53 |
| `internal/options` | 228 | aborts when it loads | ir/from-ast: identifier "optionsDict" is not in scope in <module-init>__closure_1__closure_2 | 1 / 8 |
| `internal/util/inspect` | 2807 | aborts when it loads | ir/from-ast: identifier "internalUrl" is not in scope in <module-init>__closure_2__closure_3 | 18 / 74 |
| `internal/util/types` | 120 | aborts when it loads | ir/from-ast: direct call to "ArrayBufferIsView" has no exact AST-site plan in <module-init>__closure_1__closure_2 | 1 / 15 |
| `internal/validators` | 699 | aborts when it loads | ir/from-ast: direct call to "RegExpPrototypeExec" has no exact AST-site plan in <module-init>__closure_2__closure_5 | 30 / 33 |
| `internal/util/colors` | 51 | aborts when it loads | ir/from-ast: identifier "internalTTy" is not in scope in <module-init>__closure_1__closure_2 | 1 / 2 |
| `internal/assert/myers_diff` | 191 | aborts when it loads | ir/from-ast: unknown class "ERR_OUT_OF_RANGE" in <module-init>__closure_1__closure_3 | 1 / 5 |
| `internal/assert/utils` | 83 | aborts when it loads | ir/from-ast: identifier "Error" is not in scope in <module-init>__closure_2__closure_3 | 1 / 3 |
| `internal/errors/error_source` | 165 | aborts when it loads | ir/from-ast: direct call to "getErrorSourcePositions" has no exact AST-site plan in <module-init>__closure_1__closure_2 | 1 / 3 |
| `internal/source_map/source_map_cache` | 500 | aborts when it loads | ir/from-ast: identifier "sourceMapsSupport" is not in scope in <module-init>__closure_2__closure_3 | ? / 19 |
| `buffer` | 1519 | aborts when it loads | ir/from-ast: assignment to undeclared identifier "poolSize" in <module-init>__closure_2__closure_3 | 34 / 61 |
| `internal/buffer` | 1127 | refused | class FastBuffer is read before its definition may have run (`new FastBuffer(size)`, its TDZ: #7842) | 17 / 80 |
| `util/types` | 3 | compiles |  | 0 / 0 |
| `internal/v8/startup_snapshot` | 148 | aborts when it loads | ir/from-ast: identifier "isBuildingSnapshotBuffer" is not in scope in <module-init>__closure_1__closure_2 | 0 / 12 |
| `internal/util/debuglog` | 533 | aborts when it loads | ir/from-ast: assignment to undeclared identifier "debugImpls" in <module-init>__closure_2__closure_3 | 3 / 14 |
| `internal/constants` | 56 | compiles |  | 0 / 0 |
| `fs` | 3549 | aborts when it loads | ir/from-ast: identifier "Utf8Stream" is not in scope in <module-init>__closure_2__closure_3 | ? / 122 |
| `path` | 1710 | aborts when it loads | ir/from-ast: identifier "CHAR_FORWARD_SLASH" is not in scope in <module-init>__closure_2__closure_3 | 3 / 11 |
| `internal/blob` | 672 | refused | complete synchronous numeric or Boolean function declarations are required | ? / 13 |
| `internal/encoding` | 622 | refused | class TextDecoder has a private name, which the Prepared path does not define yet | ? / 9 |
| `internal/encoding/single-byte` | 155 | aborts when it loads | ir/from-ast: direct call to "TypedArrayFrom" has no exact AST-site plan in <module-init>__closure_2__closure_3 | ? / 6 |
| `internal/encoding/util` | 72 | aborts when it loads | ir/from-ast: unknown class "Uint8Array" in <module-init>__closure_1__closure_3 | 1 / 2 |
| `internal/url` | 1762 | refused | class URLContext has a field, which the Prepared path does not define yet | ? / 28 |
| `internal/querystring` | 119 | aborts when it loads | ir/from-ast: direct call to "StringPrototypeCharCodeAt" has no exact AST-site plan in <module-init>__closure_1__closure_2 | 0 / 1 |
| `internal/process/per_thread` | 556 | refused | dynamic operation ToPrimitive of an object in a program that names 'Symbol' has no Prepared intrinsic | ? / 8 |
| `diagnostics_channel` | 478 | refused | class WeakRefMap has a field, which the Prepared path does not define yet | 4 / 16 |
| `internal/worker/js_transferable` | 150 | aborts when it loads | ir/from-ast: direct call to "setDeserializerCreateObjectFunction" has no exact AST-site plan in <module-init>__closure_1__closure_2 | 1 / 4 |
| `internal/webidl` | 1128 | aborts when it loads | ir/from-ast: unknown class "TypeError" in <module-init>__closure_2__closure_3 | ? / 32 |
| `internal/data_url` | 367 | aborts when it loads | ir/from-ast: identifier "encoder" is not in scope in <module-init>__closure_1__closure_2 | 5 / 13 |
| `internal/mime` | 517 | refused | class MIMEParams has a field, which the Prepared path does not define yet | ? / 9 |
| `querystring` | 615 | aborts when it loads | ir/from-ast: direct call to "StringPrototypeIndexOf" has no exact AST-site plan in <module-init>__closure_2__closure_3 | 2 / 12 |
| `timers` | 277 | aborts when it loads | ir/from-ast: direct call to "cleanTimer" has no exact AST-site plan in <module-init>__closure_2__closure_3 | 8 / 15 |
| `internal/linkedlist` | 55 | compiles |  | 5 / 5 |
| `internal/timers` | 822 | refused | class Timeout is read before its definition may have run (`new Timeout(callback, after, undefined, false, false)`, its TDZ: #7842) | ? / 23 |
| `internal/async_hooks` | 639 | refused | dynamic operation ToPrimitive of an object in a program that names 'Symbol' has no Prepared intrinsic | 1 / 44 |
| `internal/priority_queue` | 119 | refused | class PriorityQueue has a field, which the Prepared path does not define yet | 0 / 1 |
| `internal/async_context_frame` | 71 | refused | class AsyncContextFrame is read before its definition may have run (`AsyncContextFrame.current`, its TDZ: #7842) | 1 / 7 |
| `internal/process/task_queues` | 196 | refused | class TickObject is read before its definition may have run (`new TickObject(callback, args, asyncId, triggerAsyncId)`, its TDZ: #7842) | 2 / 9 |
| `internal/process/promises` | 497 | refused | class UnhandledPromiseRejection has a field, which the Prepared path does not define yet | 3 / 23 |
| `internal/fixed_queue` | 127 | refused | class FixedQueue has a field, which the Prepared path does not define yet | 1 / 2 |
| `async_hooks` | 309 | refused | class AsyncHook is read before its definition may have run (`new AsyncHook(fns)`, its TDZ: #7842) | ? / 4 |
| `internal/fs/utils` | 1039 | refused | class Dirent is read before its definition may have run (`new Dirent(names[i], types[i], path)`, its TDZ: #7842) | ? / 53 |
| `internal/process/permission` | 60 | compiles |  | 1 / 1 |
| `internal/assert/calltracker` | 153 | refused | class CallTrackerContext has a field, which the Prepared path does not define yet | 0 / 2 |
| `util` | 697 | aborts when it loads | ir/from-ast: identifier "utilColors" is not in scope in <module-init>__closure_2__closure_3 | ? / 27 |
| `internal/streams/utils` | 363 | aborts when it loads | ir/from-ast: identifier "SymbolAsyncIterator" is not in scope in <module-init>__closure_2__closure_11 | 20 / 26 |
| `events` | 1256 | refused | complete synchronous numeric or Boolean function declarations are required | ? / 42 |
| `internal/events/abort_listener` | 57 | aborts when it loads | ir/from-ast: unknown class "ERR_INVALID_ARG_TYPE" in <module-init>__closure_1__closure_2 | 0 / 1 |
| `url` | 1049 | aborts when it loads | ir/from-ast: identifier "urlParseWarned" is not in scope in <module-init>__closure_2__closure_4 | 8 / 14 |

### Causes, by how much they hold up, with the open PR that owns each

"Modules" is of the seven. The PR column is what the open pull requests of
2026-12-23 say and change; only 8532 was also measured (its head `dccb51cadc`,
the closures of `path` and `events`). Each program is the whole repro.

| # | cause | modules | files | owner |
| ---: | --- | ---: | ---: | --- |
| 1 | A function reads a `let`, `const` or class of the function around it: `(function () { const k = 1; function f() { return k; } f(); })()` aborts. Shows as `identifier … is not in scope`, `direct call … has no exact AST-site plan`, `unknown class …`, `assignment to undeclared identifier …` | 7 | 36 | PR 8532. On its head these four are gone from the 11 files. It conflicts with main in five `src/` files |
| 2 | **A local named like a built-in hides the global of that name in the whole program**: `const { Map, String } = primordials` in one function makes `Map` unreadable in every other. `(function () { const p = {}; (function () { p.M = Map; })(); (function () { const { M: Map } = p; new Map(); })(); })()` aborts with `identifier "Map" is not in scope`; with `M: Map2` it runs. A program of one file does not show it, every program with `primordials` meets it. It is also behind `ToPrimitive … in a program that names 'Symbol'` (10 files) | 7 | all | **none**. `builtinGlobalFacts` in `src/ir/realm/builtin-global-binding.ts` asks `!bindings.has(name)`, by name and not by scope; PRs 8539, 8599, 8652, 8706 and 8725 edit that file |
| 3 | A function declared before a class creates it: `function f() { return new A(); } class A {} f();` in a function is refused (TDZ, #7842) | 7 | 9 | none found |
| 4 | Class fields | 7 | 8 | PR 8411; private names PR 8573 |
| 5 | A class with `super(…)` in a program that has `new.target` anywhere (#8167): `internal/util` has one in `deprecate`, `primordials` has `SafeMap`. The first refusal of the whole `path` program | 7 | whole programs | **none** |
| 6 | `class SafeMap extends Map` where `Map` is a local that holds the built-in | 7 | `primordials` | PR 8578 touches the refusal's text; not confirmed |
| 7 | BigInt operands the types do not show (`internal/buffer`) | 5 | 1 | PR 8727 |
| 8 | An `async function` with a parameter inside a function: `(function () { async function f(a) { return a; } })()` is refused, `complete synchronous numeric or Boolean function declarations are required` | 2 | 3 | **none**. `src/compiler/ir-program-presentation.ts` |
| 9 | Spread in `super(…)` (`internal/errors`, seen in the whole `path` program) and in array literals | 7 | 2 | PR 8484, merged today, for `super(…)` |
| 10 | `new` through a value | not counted | | PR 8679, merged today; PR 8691 |
| 11 | `Object.assign` through a value (`const f = Object.assign; f(o, p)` aborts): where `constants` stops | not counted | | PR 8429 |

Causes 1, 2, 3 and 5 stop every one of the seven modules, `path` first. Behind
1, on the head of 8532, come `redeclaration of 'start'` (`path`), classes in a
function (merged since with 8421) and `box of a non-primitive value` (`path`).

The census as the script prints it:

| blocker | modules held up | files | functions | example |
| --- | ---: | ---: | ---: | --- |
| identifier "x" is not in scope | 7 / 7 | 29 | 120 | `internal/assert`, function lazyError |
| direct call to "x" has no exact AST-site plan | 7 / 7 | 24 | 172 | `internal/assert/assertion_error`, function addEllipsis |
| dynamic operation ToPrimitive of an object in a program that names 'x' has no Prepared intrinsic | 7 / 7 | 10 | 16 | `internal/errors`, top-level code |
| class x is read before its definition may have run (`x`, its TDZ: #7842) | 7 / 7 | 9 | 12 | `internal/errors`, whole file |
| class x has a field, which the Prepared path does not define yet | 7 / 7 | 8 | 8 | `internal/util`, whole file |
| assignment to undeclared identifier "x" | 7 / 7 | 5 | 6 | `internal/options`, function refreshOptions |
| unknown class "x" | 6 / 7 | 11 | 23 | `internal/util/inspect`, function formatArrayBuffer |
| closure … reads "x", a local of its enclosing function x after the closure is created | 5 / 7 | 4 | 5 | `buffer`, function fromString |
| dynamic numeric operator on a BigInt operand in … (#7526) | 5 / 7 | 1 | 2 | `internal/buffer`, function writeBigInt64BE |
| complete synchronous numeric or Boolean function x are required | 2 / 7 | 3 | 3 | `assert`, top-level code |
| closure inside … captures non-local binding "x": a slot or nested function x no capture field | 2 / 7 | 2 | 2 | `diagnostics_channel`, function wrapStoreRun |
| redeclaration of 'x' | 2 / 7 | 1 | 1 | `diagnostics_channel`, function tracingChannelFrom |
| array literal with a spread element | 1 / 7 | 1 | 1 | `internal/encoding/single-byte`, top-level code |
| class x has a private name, which the Prepared path does not define yet | 1 / 7 | 1 | 0 | `internal/encoding`, whole file |

## Result

Main `d2e797edd0` plus this branch, Node v24.24.0's `lib/` and tests, 2026-12-23,
after the review below; the run before it, on main `09b167e2e0`, gave the same
verdicts.

**The runner's figure is still 0 of 138.** Same sample as #8549
(`--sample 150 --jobs 2 --timeout-s 180`): 138 refused, 12 out of scope, first
reason `assert` 123 and `module` 15.

- `path` and `buffer` no longer count as missing in a script program:
  `test/common/index.js` lacks seven modules now (`assert`, `child_process`, `fs`,
  `net`, `url`, `util`, `worker_threads`), not nine. In the 16 files whose graph holds
  an ES module both still count.
- 109 files now stop at one compiler refusal, cause 5. Before, 107 stopped at
  `module binding module has no exact typed storage`, which was only the missing
  CommonJS loader.
- The 65 files named after `path`, `querystring`, `events`, `punycode` and parts
  of `buffer`: all refused, `assert` missing.
- The figure cannot move for these files alone: `test/common` registers an
  `exit` listener, which the verdict rules count as unverified. Eight of the
  5,024 files do not load `test/common`; one passes, as before
  (`parallel/test-regression-object-prototype.js`).

What runs where:

| | in Node | on js2 |
| --- | --- | --- |
| a program of its own CommonJS files | yes | **yes**, `require('./dep')` passes in the runner |
| `path` | loads and works | refused: cause 5 |
| `events`, `buffer`, `querystring`, `string_decoder` | load and work | not reached: they need causes 1 to 5 |
| `util/types` | loads | aborts: cause 1 |
| `constants` | loads and works | its source and the bindings run up to `ObjectAssign(…)`, then it aborts: cause 11 |
| `punycode` | stops by name: `isInsideNodeModules` | aborts: cause 1 |
| `util`, `assert`, `url`, `fs` | stop by name at the first binding js2 lacks: `trace_events`, `errors`, `url_pattern`, `fs` | not provided |

Checks of js2's own parts against the real ones:

- Generated `primordials` against Node's file run whole: the 220 names of the
  seven closures and `fs` agree in type, function name and length, on Node 22,
  24 and 25.
- The `buffer` binding against Node 24.24's own in 20,000 random rounds: no
  difference.
- The `constants` binding equals Node's (`os`, `fs`). `crypto` is empty, as in a
  Node without OpenSSL; the rest throws.
- Node's own tests in real Node 24.24 with these `path`, `events`, `querystring`
  and `buffer` in place of its own: 93 files as before, 42 differ. 36 of those
  end at something absent by name (lazy modules such as `internal/event_target`,
  `getProxyDetails`, `isInsideNodeModules`, `process.nextTick`, `process.emitWarning`).
  The other six mix ours with Node's: a second `Buffer`, a second `process`
  whose `cwd` the test replaces, `domain`, `structuredClone`.

### Limits

- **ES modules**: `import path from 'node:path'` is not served. An ES module
  graph is still a program of several sources, where a class is refused (#7842),
  and no ES module with an import can pass the runner. A built-in that a
  CommonJS file of such a graph requires counts as missing too. The way there is a
  generated module per builtin, reached through `projectResolutions`, that
  re-exports what the loader returns.
- Only files that load with a module are in the program. A `require` inside a
  function of `lib/` throws by name.
- **No test of a module that loads `internal/util` can pass yet**, which is all of
  the provided ones but `constants` and `util/types`: that file can start a
  promise, and the runner does not see an unhandled rejection. The rule goes by
  file and not by what the test calls, so `path` is held up too. The way out is a
  report of unhandled rejections from the program.
- `process` is the platform `linux`, `x64`, without environment variables; the
  build fixes `cwd()`. `config` says: no ICU, inspector or OpenSSL.
- V8's private symbols are ordinary symbols, so an own-key list shows them.
- `getProxyDetails`, `getPromiseDetails`, `previewEntries`, `getConstructorName`,
  `isPromise` and `isProxy` need the compiler: no JavaScript can answer them.

### Order that opens `path`

Causes 5 and 2, then 1 (PR 8532), then 6. 2 and 5 have no owner.
`util` and `assert` then need the bindings `trace_events` and `errors` and cause 8.

### Refactor

The scan of one source (`sourceFacts` and its helpers) moved from `graph.mts` to
`scripts/node-tests/source-facts.mts`, without a change: `graph.mts` is 63
lines shorter and holds the graph only. In `measure.mts` the compile takes one
`TestProgram` in place of the graph's parts.

`gapKind` (`scripts/ir-census/gap-kind.mjs`) replaces `blockerKind` of this census
and `normalise` of `prepared-analyze.mjs`, which gave a gap two texts.

## Review

An adversarial review of `2abdbf4686` found the following; all of it is fixed.

| finding | resolution |
| --- | --- |
| `require('process')` handed tests a reduced object: `p.exitCode = 1`, `version`, `argv`, `pid` and `setUncaughtExceptionCaptureCallback` passed where Node fails | `process` is never provided. Every string-named member that Node 24.24's `process` has and js2 lacks throws by name, also on assignment and for `process.features.*` |
| `primordials` was sloppy | strict, frozen, without a prototype: `SafeStringPrototypeSearch` with a frozen RegExp throws as in Node |
| `cluster`, `punycode` and `wasi` counted as provided | a computed `require` makes a closure unknown, and `provides` loads the module once in a bare context |
| a built-in was called provided inside an ES module graph | it is there for script programs only |
| an `…Apply` for every method | read from Node's `varargsMethods` |
| the library's sources were not scanned; a gap in a microtask went unseen | each library file of the program goes through the rules of `unverified.mts`. Only a promise, an `async` function or a scheduling call starts a microtask, and each of these, in the test or the library, bars a pass |
| two lists of the wrapper's parameters, two normalisers, two hidden prototypes missing, `isWeakMap` read a method at the call | one of each; the types binding reads its methods once |

`Object.setPrototypeOf(primordials, null)`, as Node writes it, aborts on js2 when
called there, so the object is created without a prototype.
