# Standalone I/O (STDIN / STDOUT / STDERR)

By default, when you compile with `--target wasi`,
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
- `readSync` and `writeSync` take a `position`. Without one they go on from where the file is, and `readSync` may
  then answer fewer bytes than the buffer holds before the end of the file.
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

### Starting the same WASI command again in Node

The Node runner can grant a command permission to start a fresh copy of its own Wasm
bytes. Both names below are absolute paths in the guest. The runner never reads a
program from either path.

```js
import { runCommand } from "@loopdive/js2/threads";

process.exitCode = runCommand(binary, {
  args: ["/app.js"],
  selfSpawn: "/bin/js2",
});
```

With the WASI Node library this sets `process.execPath` and `process.argv[0]` to
`/bin/js2`. When the build includes Node's `child_process`, the command can start
itself by `spawn`, `execFile`, `fork` and their synchronous forms, as in
`spawnSync(process.execPath, [process.argv[1], ...args])`: with pipes, `"ignore"`,
`"inherit"` and for `fork` a channel for messages in JSON. Other descriptors than
the first three are refused (`ENOTSUP`). Any other program is not found (`ENOENT`),
the shell of `exec` included. This grant does not add modules to a build.

The child receives its own arguments and guest environment, no preopened
directories and no permission to start another copy. Its stdin is empty unless the
command gives it a stream. Children end with the command: at most 64 run at once,
those left when it ends are killed, and `detached` is refused. A host that runs under
`node --permission` needs `--allow-child-process` and
`--allow-worker`. The runner reserves descriptor 2147483646 and the variables `JS2_WASI_EXEC_PATH` and `JS2_WASI_SPAWN_FD` for
this exchange over WASI. Omit `selfSpawn` to leave the descriptor unavailable.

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

Use [`--wasi-version`](cli.md#--wasi-version) to build the component directly.
Wasmtime 46 or later supports the 0.3.0 interfaces. For a newer patch, use a host that provides it.

```bash
npm install --save-dev @bytecodealliance/jco@1.17.6
js2wasm program.ts --target wasi --wasi-version 0.3 --wit
wasmtime run -W gc=y,function-references=y,tail-call=y,exceptions=y --dir . program.wasm
```

The adapter uses native component streams and futures. It supports standard I/O,
arguments, environment variables, clocks, timers, randomness, exit codes and basic
file operations in preopened directories. It imports only the interfaces the program needs.
A program that needs an unsupported call, such as `fd_readdir` or `sock_accept`,
fails at build time with the name of the import.

To convert an existing Preview 1 module in a source checkout, run
`node scripts/wasi-p3-component.mjs program.wasm -o program.p3.wasm`.
For benchmarks see [native messaging](../examples/native-messaging/README.md#wasi-03).

Without a WASI runtime behind it, `--target wasi` also covers programs that use `readSync` and `writeSync` from
`node:fs`: they are compiled to `fd_read` and `fd_write`.

## Summary

| Operation         | JS you write                     | WASI mechanism           |
| ----------------- | -------------------------------- | ------------------------ |
| Read all of STDIN | `readFileSync(0, "utf8")`        | `fd_read` on fd 0        |
| Write STDOUT      | `console.log(...)`               | `fd_write` on fd 1       |
| Write STDERR      | `console.warn` / `console.error` | `fd_write` on fd 2       |
| Write a file      | `writeFileSync(path, data)`      | `path_open` + `fd_write` |
