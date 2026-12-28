---
id: 9442
title: "Run --target wasi programs as components of WASI 0.3, and measure them"
status: done
completed: 2026-12-25
created: 2026-12-25
updated: 2026-12-28
priority: medium
feasibility: medium
reasoning_effort: high
task_type: feature
area: host-interop
language_feature: wasi
goal: wasi-async-runtime
sprint: current
es_edition: n/a
related: [2643, 2658, 2776, 8920, 9038, 9287]
origin: "Thomas, 2026-12-25: port the WASI proof of concept to the newest WASI and benchmark it; Node's own modules stay as they are, WASI only below them."
---

# #9442 — Components of WASI 0.3

WASI 0.3.0 was ratified in June 2026 (0.3.3 is the newest tag), and Wasmtime runs it by default since version 46. js2
wrote WASI 0.1 only; the way to 0.2 was the official adapter (#2643), and 0.3 had no adapter (#2658).

## Implementation Plan

- `scripts/wasi-p3/calls.wat`: the calls of WASI 0.1 that js2 makes (16, `system-calls.ts` of PR 9162 included), each
  answered with the interfaces of 0.3. Its state is in a memory of its own.
- `scripts/wasi-p3/interfaces.mjs`: the interfaces as imports of the component, and which calls need which.
- `scripts/wasi-p3-component.mjs`: links program, calls and host. The program is not changed or decoded.
- `scripts/lib/jco.mjs`: where the installed jco is, out of `wasi-p2-component.mjs`; both scripts use it.
- Removed: the spike of #2658 and the host that was never compiled (#2776).

Why the layer is outside the compiler: it serves the legacy path, the IR path and Node's own library alike. All three
end in the same calls, so Node's modules need no second version of anything for 0.3 (#9038, "The thin layer on WASI").

## Acceptance

- [x] The hosts of `examples/native-messaging` answer the same on 0.1 and 0.3, 64 MiB in one message included.
- [x] A program that makes every call says the same on both (`tests/issue-9442-wasi-0-3-component.test.ts`).
- [x] The component imports 0.3 only, and only what the program can use.
- [x] Benchmark of 0.1, 0.2, 0.3 and Node, cold and warm: `examples/native-messaging/bench-wasi.mjs`, figures in the
  README next to it.
- [x] Quality: no copy of the code that finds jco; one table each for calls and for interfaces.

## Checked with code that is not on main yet

On the branch of PR 9162 (`b35bf64ec8`, WASI on the IR path), a program with `process.argv`, `process.env`, `node:fs`,
timers and an exit status, and one with Node's own `lib/path.js` as main joins it to a program, print the same as
module and as component; the second also the same as Node 24.24.0.

## Follow-up, 2026-12-28

The optional jco peer now supports command builds directly in the compiler. Select WASI 0.1, 0.2, 0.3 or
`latest` with `--target wasi --wasi-version` or the API's `wasiVersion`. The defaults are unchanged. The 0.2
adapter declares 0.2.3 interfaces. Select a 0.3 patch explicitly through 0.3.3, the current `latest`.

The 0.3 adapter and WAT live in `src/compiler/component/preview3/` so they ship in the lazy compiler bundle.
The conversion script uses the same implementation. One list of imported calls determines both ends of the
linking table. Unimplemented calls, including `fd_readdir` and `sock_accept`, fail at build time by name.
Serving HTTP and sockets directly through WASI 0.3 remains outside this adapter.

Checked the emitted command formats with Wasmtime 52.0.1 and the WIT extracted by jco. The timer test now
waits for the first timer before sending input, so it is independent of Wasmtime startup time.

## Website compatibility report

Compare the same official Preview 1 commands before and after component adaptation.
Keep the host baseline separate from JS² compiler results. Exercise TypeScript commands
with upstream CLI test inputs and expectations, and publish per-case results with the
exact suite revision.

Measured with the pinned WebAssembly/wasi-testsuite runner and Wasmtime 52.0.1.
All three TypeScript commands pass on each of six targets. Of 72 upstream programs,
72 pass directly, 63 through 0.2 and 13 through each 0.3 patch. The remaining 59
on 0.3 fail to link (57 missing imports and two repeated imports).

The official Rust poll_oneoff_stdio test exposed a missing dependency. Polling stdin
needs the stdin interface even when a command never imports fd_read. A small WAT
regression test exercises this independently of the external suite. See
[the measurement instructions](../../docs/wasi-compatibility.md).

## December 28 follow-up on input and timers

On [d06378f37a](https://github.com/loopdive/js2/actions/runs/52258426469/job/161606094592),
input could arrive before the first timer and the pipe could close before the second.
The driver now waits for the program to print `early` before writing the input and
`late` before closing stdin. This preserves the asserted output with a slow startup.
The [Wasmtime 52 smoke job on ea111ca3](https://github.com/loopdive/js2/actions/runs/52262320400/job/161618993044)
passed, including the component test.
