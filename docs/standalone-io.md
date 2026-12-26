# Standalone I/O (STDIN / STDOUT / STDERR)

When you compile with `--target wasi` (or `--standalone` with WASI imports),
the output is a pure-Wasm module with no JavaScript host. It talks to the
outside world through WASI Preview 1 file descriptors. This page shows the
idiomatic patterns for reading STDIN and writing STDOUT/STDERR, plus the command
to run the result.

All examples assume a WASI-capable runtime (Wasmtime 44+; from 47 on the `-W` flags are not needed).
For other engines and known gaps see [Running compiled programs outside Node](running-outside-node.md). For code you do not trust see
[Running code you do not trust](untrusted-code.md). Compile with:

```bash
js2wasm program.ts --target wasi -O2
```

and run with the proposal flags WasmGC output needs:

```bash
wasmtime -W gc=y,function-references=y,tail-call=y,exceptions=y program.wasm
```

> Use this targeted flag set, **not** `-W all-proposals=y`: all-proposals also
> enables the stack-switching proposal, which Wasmtime 44/45 rejects at module
> load (`the wasm_stack_switching feature is not supported on this compiler
configuration`), so the module exits before running anything.

## Writing STDOUT

`console.log` is routed to file descriptor 1 (stdout) via WASI `fd_write`:

```ts
export function main(): void {
  console.log("hello from wasm");
}
```

```bash
$ wasmtime -W gc=y,function-references=y,tail-call=y,exceptions=y program.wasm
hello from wasm
```

## Writing STDERR

`console.warn` and `console.error` are routed to file descriptor 2 (stderr):

```ts
export function main(): void {
  console.error("this goes to stderr");
}
```

```bash
$ wasmtime -W gc=y,function-references=y,tail-call=y,exceptions=y program.wasm 2>err.txt
$ cat err.txt
this goes to stderr
```

## Reading STDIN

Read the whole input at once with `readFileSync` from `node:fs`:

```ts
import { readFileSync } from "node:fs";

const input = readFileSync(0, "utf8");
process.stdout.write(input);
```

```bash
$ echo "some input" | wasmtime program.wasm
some input
```

Read it as it arrives with `process.stdin`, by its events or with `for await`:

```ts
process.stdin.setEncoding("utf8");
let lines = 0;
for await (const text of process.stdin) lines += text.split("\n").length - 1;
console.log(String(lines));
export {};
```

`readSync(0, bytes, 0, bytes.length, null)` fills a buffer of your own and answers 0 at the
end. The older `readStdin()` builtin compiles but fails at run time today
([#8918](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8918-wasi-build-drops-host-functions-with-a-warning)).

## Writing arbitrary files

`writeFileSync` opens a path with WASI `path_open` and writes via `fd_write`.
The runtime must grant directory access with `--dir`:

```ts
import { writeFileSync } from "node:fs";

export function main(): void {
  writeFileSync("out.txt", "file contents");
}
```

```bash
$ wasmtime -W gc=y,function-references=y,tail-call=y,exceptions=y --dir . program.wasm
$ cat out.txt
file contents
```

## `process` and `node:fs`

The IR path, the default, has these members itself. A program that takes more of `node:fs`, or
`node:fs/promises`, gets [Node's own `fs`](#nodes-own-fs); one that names another member of `process` is refused with its name.

| Module    | Members                                                                                                                      |
| --------- | ---------------------------------------------------------------------------------------------------------------------------- |
| `process` | `argv`, `env`, `exit`, `exitCode`, `stdin`, `stdout`, `stderr`, `nextTick`, `platform`, `cwd`                                |
| `node:fs` | `readFileSync`, `writeFileSync`, `appendFileSync`, `existsSync`, `openSync`, `closeSync`, `readSync`, `writeSync`            |

- `process.argv` begins with `"wasi"` and the name of the program, `process.platform` is
  `"wasi"`, and `process.cwd()` is `/`.
- Texts are read and written as UTF-8, Latin-1 or `hex`. Bytes arrive as a `Uint8Array` whose
  `toString()` decodes them, without the other methods of Node's `Buffer`.
- Errors have Node's `code` and message, such as `ENOENT: no such file or directory, open 'x'`.
- `readSync` and `writeSync` go on from where the file is: they take no `position`.
- `process.stdin` has `on`, `once`, `off` and their long names, `read`, `pause`, `resume`,
  `isPaused`, `destroy`, `setEncoding`, `fd`, `readableEnded` and `for await`; the events are `data`, `readable`,
  `end` and `close`. `stdout` and `stderr` have `write` and `fd`. There is no `pipe`.
- A `process.nextTick` callback runs among the promise jobs, in the order they were made.
- `stdout.write` and `stderr.write` are done when they return.

### Node's own `fs`

Only with `--target wasi`. `import { readdirSync } from "node:fs"` compiles Node's original source, with WASI below it: files,
directories, links, streams, callbacks and promises. The program is larger and takes longer to compile than
one with the members above alone. The host has to grant the directories. Missing are what WASI lacks: `watch`, and the
owner and mode of a file.

## Running the output across runtimes

A `--target wasi` build is a **WasmGC** module. Any runtime that runs it must
support the proposals the codegen relies on — **GC, typed function references,
tail calls, and exception handling**. The flags differ per runtime:

| Runtime            | Command                                                                                                                | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Wasmtime** (44+) | `wasmtime -W gc=y,function-references=y,tail-call=y,exceptions=y program.wasm`                                         | Use this **targeted** flag set, **not** `-W all-proposals=y` — all-proposals also turns on stack-switching, which Wasmtime 44/45 rejects at module load (`the wasm_stack_switching feature is not supported on this compiler configuration`), so the module exits before running. Add `--dir .` to grant filesystem access (see [Writing arbitrary files](#writing-arbitrary-files)).                                                                                                                              |
| **Bun**            | `bun -b program.wasm`                                                                                                  | Executes the WasmGC module directly; the required proposals are on by default — no extra flags.                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Deno**           | a small `WebAssembly.instantiate` / `node:wasi` loader `.ts`, run with `deno run --allow-read --allow-write loader.ts` | Deno runs the V8 WasmGC engine, but `deno run program.wasm` on a `--target wasi` command module does **not** work — Deno loads a bare `.wasm` as a WASM ES module and leaves `wasi_snapshot_preview1` unresolved (`error: Import "wasi_snapshot_preview1"…`). Instantiate it from a loader that supplies WASI (or, for a native Deno host, write against `Deno.stdin`/`Deno.stdout` directly — see [examples/native-messaging](../examples/native-messaging/README.md#deploy-it-turnkey-chrome-host-recipe-2812)). |

> **STDIN/STDOUT/STDERR** map to WASI fds 0/1/2 in every runtime above — the I/O
> patterns on this page are runtime-independent. Only the launch flags differ.

### As a component of WASI 0.3

`--target wasi` writes a module for WASI 0.1. To run it on a host of the Component Model,
turn it into a component of WASI 0.3, in a checkout of this repository:

```bash
node scripts/wasi-p3-component.mjs program.wasm -o program.p3.wasm
wasmtime run -W gc=y,function-references=y,tail-call=y,exceptions=y --dir . program.p3.wasm
```

It asks the host only for the 0.3 interfaces the program can use, needs Wasmtime 46 or later
and answers as the module does. How fast it is:
[examples/native-messaging](../examples/native-messaging/README.md#wasi-03).

### The `node:fs` host variant (`--link node:fs`)

If you compiled a `node:fs` host module instead of a pure WASI command (i.e. the
source uses `readSync`/`writeSync` from `node:fs`), there are two ways to run it:

- **`--target wasi` alone** (no `--link`): the `node:fs` calls are lowered
  **inline** to WASI `fd_read`/`fd_write`, so the module is a self-contained WASI
  command — run it under any runtime in the table above.
- **`--link node:fs`**: the module instead _imports_ a stable `node:fs`
  interface and must be linked against a provider before it runs — the
  [`node-fs.wat`](../examples/native-messaging/node-fs.wat) adapter (maps
  `node:fs` → WASI `fd_read`/`fd_write`), a native WASI host, or the real
  `node:fs` module under a JS host. Running a `--link node:fs` module under bare
  `wasmtime` with no link step fails with `unknown import: node:fs::readSync`
  (loopdive/js2wasm#389 bug 2) — link it first. See
  [`examples/native-messaging/README.md`](../examples/native-messaging/README.md)
  for the full recipe.

## Summary

| Operation         | JS you write                     | WASI mechanism           |
| ----------------- | -------------------------------- | ------------------------ |
| Read all of STDIN | `readFileSync(0, "utf8")`        | `fd_read` on fd 0        |
| Write STDOUT      | `console.log(...)`               | `fd_write` on fd 1       |
| Write STDERR      | `console.warn` / `console.error` | `fd_write` on fd 2       |
| Write a file      | `writeFileSync(path, data)`      | `path_open` + `fd_write` |
