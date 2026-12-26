# Native Messaging host, compiled by js2wasm to standalone WASI

[Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)
protocol lets a browser extension talk to a native binary on the user's
machine. The browser launches the host process and exchanges messages over the
process's **stdin** and **stdout**, framing each message as a **4-byte
little-endian length prefix** followed by a **UTF-8 JSON body**.

This is a natural fit for `--target wasi`: compile a TypeScript host to a single
`.wasm`, run it under `wasmtime`/`wasmer`, and point the browser at a thin wrapper
script. This directory contains:

```
examples/native-messaging/
  nm_js2wasm_node_fs.ts       ← host via synchronous node:fs readSync/writeSync
  nm_js2wasm_node_process.ts  ← host via async process.stdin Readable + process.stdout.write
  bench-wasi.mjs              ← the same host on WASI 0.1, 0.2, 0.3 and in Node, timed
  README.md           ← this file
  nm_js2wasm_node_fs.json     ← Native host manifest template
  manifest.json       ← Web extension manifest
  nm_js2wasm_node_fs.sh       ← wasmtime/wasmer wrapper the browser invokes
  background.js       ← MV3 Web extension background `ServiceWorker` script
```

## Two hosts, one wire protocol — a comparison

The point of this directory is a side-by-side comparison: the **same** echo host
(read a framed message off stdin, write the framed echo to stdout) written
against **two different host surfaces**. They all speak the identical Native
Messaging wire protocol, so a single framed request comes back **byte-identical**
from both (pinned by [`tests/native-messaging-comparison.test.ts`](../../tests/native-messaging-comparison.test.ts)).
What differs is the API each reaches for to touch stdio — and therefore the wasm
imports it emits, whether the read loop is synchronous or event-driven, and which
runtimes can launch the result. The original report ([loopdive/js2wasm#389](https://github.com/loopdive/js2wasm/issues/389))
asked for a host that runs under a WASI runtime, "not chasing Node.js": both hosts
import `wasi_snapshot_preview1` only.

| Variant                                                      | Host surface                                    | Source import                                                                              | Sync or async                                                  | Emitted wasm imports                                                                    | Runs natively under                                       | Compiles to                                                         |
| ------------------------------------------------------------ | ----------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------------------------------------------------------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------- |
| [`nm_js2wasm_node_fs.ts`](./nm_js2wasm_node_fs.ts)           | Node synchronous `node:fs` fd IO                | `node:fs` (`readSync`/`writeSync`)                                                         | **sync** — `readSync`/`writeSync` read-until loop              | only `wasi_snapshot_preview1` | `wasmtime` **and** unmodified under real `node`           | standalone WASI P1 command module  |
| [`nm_js2wasm_node_process.ts`](./nm_js2wasm_node_process.ts) | Node async streaming stdio                      | `process.stdin` (global) Readable + `process.stdout.write`                                 | **async** — event-driven `'data'`/`'end'`, incremental framing | only `wasi_snapshot_preview1`                                                           | `wasmtime` (drives the injected fd0 reactor / event loop) | standalone WASI P1 command module with an event loop                |

The comparison test **discovers** variant files on disk, runs each that lowers to
a standalone WASI command module and asserts the byte-identical echo. Each of them
also becomes a component of WASI 0.3: see [below](#wasi-03).

> **Why `nm_js2wasm_node_process.ts` writes a `Uint8Array`, not a string.** Its
> `process.stdin` `'data'` chunks arrive as strings (one char per raw byte), but
> the framed response is written via `process.stdout.write(uint8Array)` so the
> binary 4-byte length prefix and any high body byte go out verbatim — a string
> argument would be UTF-8 re-encoded and corrupt those bytes. It also references
> the `process` **global** (not `import process from "node:process"`): the
> `process.stdin` Readable prelude (#2632) deliberately leaves a user-imported
> `process` binding alone, so the global surface is what lowers to the async
> stream. And its `main` is intentionally **not exported** — an exported no-arg
> `main` is both the `_start` target and the top-level call, which would register
> the stdin listeners (and thus echo every frame) twice.

## Status: a working drop-in host

This host now exercises the **full** Native Messaging loop under `--target
wasi`: read the framed JSON message off stdin (fd=0), route debug to stderr
(fd=2), and write a **correctly framed** JSON response — the binary 4-byte
little-endian length prefix plus the JSON body — to stdout (fd=1) with no
trailing newline. The two stdout gaps that previously blocked this are closed
(#1618, #1651).

As of **#2631** the host uses the **real Node fd-based synchronous primitives**
`fs.readSync(fd, …)` / `fs.writeSync(fd, …)` from `node:fs` instead of the
js2wasm-specific `process.stdin.read(buf, offset)` shape — which matched **no**
real Node API (`process.stdin` is an async Duplex stream with no synchronous
buffer-filling `read`; loopdive/js2wasm#389). The same source now (a) compiles via
js2wasm to standalone WASI **and** (b) runs **unmodified** under real `node`.

**To get a module you can run directly under `wasmtime`, compile with `--target
wasi`**: the `node:fs` `readSync`/`writeSync` calls become
`wasi_snapshot_preview1` `fd_read`/`fd_write`, so the emitted module imports ONLY
`wasi_snapshot_preview1` and owns its own memory (#2655). This is the runnable
standalone path the loopdive/js2wasm#389 reporter wanted.

| Capability                                            | Status | Detail                                                                                                                                                                                                                             |
| ----------------------------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Read framed message from stdin                        | works  | `readSync(0, buf, { offset, length })` does a binary, incremental fd=0 read into the caller's buffer, returning the byte count (#2631); `length` is the remaining-to-target count so a read never over-reads into the next message |
| Decode the 4-byte LE length prefix                    | works  | byte math on the first 4 bytes of the read header buffer                                                                                                                                                                           |
| Route debug to stderr (fd=2)                          | works  | `writeSync(2, bytes, …)` — keeps the stdout protocol stream clean (#2631)                                                                                                                                                          |
| Write raw bytes to stdout with no newline             | works  | `writeSync(1, bytes, off)` → `fd_write(1, …)`, partial-write loop drains the whole buffer, no `\n` (#2631)                                                                                                                         |
| Emit the **binary 4-byte LE length prefix** on stdout | works  | the length prefix + body live in ONE buffer written with a single `writeSync` (atomic framing, #2526)                                                                                                                              |

The response is framed with `writeSync(1, …)` — the 4-byte LE length prefix and
the body bytes in one `Uint8Array`, written atomically — mirroring the Node.js
host API used by the reference hosts (`nm_assemblyscript.ts`, `nm_javy.js`,
`nm_qjs_wasi.js`). `fs.readSync`/`fs.writeSync` are also what Javy uses
(`Javy.IO.readSync`).
Request bodies larger than 1 MiB can be streamed into the host as successive
<=1 MiB Native Messaging frames, and each frame is echoed independently. It is
a drop-in host for byte-exact request/response framing; the only
external dependency is a WASI preview1 runtime to launch it (see "Run it"
below).
The host also accepts the reported single-frame 64 MiB JSON string shape and
streams it back as <=1 MiB JSON string response chunks, so the compiled module
does not need to allocate the full request body at once.

## The host source

[`nm_js2wasm_node_fs.ts`](./nm_js2wasm_node_fs.ts) follows the reference-host shape
guest271314 uses across runtimes:

- **`nodeFsRead()` / `nodeFsWrite()`**: one `readSync(0, buf, { offset, length })` and a
  loop over `writeSync(1, …)`, handed to the shared core
  [`nm_js2wasm_sync_framing.ts`](./nm_js2wasm_sync_framing.ts).
- **`runNmHost()`** (core): the continuous port loop. It reads the 4-byte
  little-endian length and the body into one buffer the size of a frame. A body up to
  1 MiB goes back byte for byte, prefix and body in one write (#389, #1753, #2526).
- **`splitMessage()`** (core): a larger body leaves as frames of up to 1 MiB, an array
  split at its commas, a string anywhere. The bytes are read to where they stand in the
  frame, so nothing but the start of the next frame is copied.

Diagnostics go to **stderr** (so they never corrupt the stdout protocol
stream). The application logic — here, a byte-exact echo for one request frame
at a time — lives entirely in the loop body and is the part you'd replace for a
real host that decodes `message`, dispatches on a command field, and frames
structured responses with `sendMessage()`. Carrying the body as bytes (rather
than a string) is also forward-compatible with Chromium's in-progress
`Uint8Array` Native Messaging support — the protocol body is fundamentally a
byte buffer.

## Build to `.wasm`

From the repo root (works immediately after `pnpm install`, no build step):

```bash
mkdir -p examples/native-messaging/out
# Standalone, runs directly under wasmtime — imports ONLY wasi_snapshot_preview1:
npx tsx src/cli.ts examples/native-messaging/nm_js2wasm_node_fs.ts --target wasi -o examples/native-messaging/out
```

(Once the package is built — `pnpm run build` — or installed from npm, you can
use the `js2wasm` bin directly: `npx js2wasm nm_js2wasm_node_fs.ts --target wasi -o out`.)

This produces `out/nm_js2wasm_node_fs.wasm`, a self-contained WASI Preview-1 command
module: the `node:fs` `readSync`/`writeSync` calls lower **inline** to
`wasi_snapshot_preview1` `fd_read`/`fd_write`, so the module imports ONLY
`wasi_snapshot_preview1`, owns + exports its own `memory`, and runs directly under
`wasmtime` with no link step (#2655).

> **Running the output under a runtime** (the exact Wasmtime `-W` proposal flags
> plus `bun -b` / Deno) is documented in
> [Standalone I/O → Running the output across runtimes](../../docs/standalone-io.md#running-the-output-across-runtimes).

> The `-o` flag is an **output directory**, not a filename. js2wasm names the
> output after the input basename (`nm_js2wasm_node_fs.wasm`).

### What is `out/nm_js2wasm_node_fs.imports.js`?

Alongside `nm_js2wasm_node_fs.wasm`, js2wasm emits **`nm_js2wasm_node_fs.imports.js`** (plus `nm_js2wasm_node_fs.d.ts`).
It is the **generated host-imports glue** a compiled module needs when you
instantiate it from a JavaScript host. It re-exports `createImports`,
`instantiateBytes`, and `instantiateFromUrl` from the `js2wasm` runtime package,
wiring up the module's import manifest and string pool:

```js
import { instantiateBytes } from "./out/nm_js2wasm_node_fs.imports.js";
const { instance } = await instantiateBytes(wasmBytes, deps, options);
instance.exports.main();
```

For **this** example it is **not used at runtime**: the Native Messaging host
is a fully standalone `--target wasi` module whose only imports are the WASI
preview1 syscalls (`fd_read`/`fd_write`), which the runtime — `wasmtime`,
`wasmer`, `wazero`, or Node's WASI — supplies directly. So the `nm_js2wasm_node_fs.sh`
wrapper launches `nm_js2wasm_node_fs.wasm` under a WASI runtime and `nm_js2wasm_node_fs.imports.js` is
never imported.

The glue file is emitted unconditionally by the compiler because the **same
module can also be driven from a JS host** (e.g. instantiated in the browser or
in Node via `WebAssembly.instantiate`), where the import wiring it provides is
required. Treat it as the JS-host on-ramp for the module; for the standalone
WASI path it is a harmless extra artifact you can ignore or delete.

## Run it under a WASI runtime

`nm_js2wasm_node_fs.sh` wraps the runtime invocation. `wasmtime` is **not bundled** with this
repo — install it from <https://wasmtime.dev> (or use `wasmer` /
[wazero](https://github.com/tetratelabs/wazero); see
[`../wasi/README.md`](../wasi/README.md) for the full runtime matrix and how to
wrap a `.wasm` as a single self-contained native executable).

Once built, exercise the read → decode → respond loop by piping a framed
message. The 4-byte prefix below (`\x0d\x00\x00\x00`) declares a 13-byte body
`{"ping":true}`:

```bash
printf '\x0d\x00\x00\x00{"ping":true}' | ./examples/native-messaging/nm_js2wasm_node_fs.sh
```

You'll see the host's stderr diagnostic (received-length + decoded body
length) and its stdout response, framed with the binary 4-byte LE length
prefix followed by the JSON body — exactly the bytes browsers expect.

For an automated byte-exact check (build + run under wasmtime, asserting the
stdout frame and a clean stderr), run [`smoke-test.sh`](./smoke-test.sh) —
the same script CI runs (`.github/workflows/native-messaging-smoke.yml`):

```bash
./examples/native-messaging/smoke-test.sh
```

### Manual wasmtime memory stress

For opt-in local memory measurements, use
[`stress-memory.mjs`](./stress-memory.mjs). It builds the WASI host, streams
<=1 MiB Native Messaging request frames into wasmtime, drains framed stdout
without retaining the response body, and samples the wasmtime child RSS. The
default run uses
`JSON.stringify(Array(209715))`, whose body is exactly 1 MiB:

```bash
node examples/native-messaging/stress-memory.mjs
```

To reproduce the reported 64x browser workload shape without adding a heavy CI
test, run the same harness manually:

```bash
node examples/native-messaging/stress-memory.mjs --reported-64mib
```

`--reported-64mib` sends the `Array(209715 * 64)` body split into <=1 MiB
request frames and, by default, kills the wasmtime child if sampled RSS grows
more than 256 MiB above the first sample or if the run exceeds 180 seconds. The
harness streams request bytes, drains framed stdout without retaining response
bodies, and validates that each response frame is <=1 MiB. Because the host now
treats each Native Messaging frame independently, this mode is a memory and
frame-budget stress rather than a logical 64 MiB JSON response assertion.
`--max-request-frame-bytes` and `--max-response-frame-bytes` can tighten the
frame budgets; `--allow-large-response-frame` remains only for measuring older
wasm builds that predate the chunked writer.

The unit tests also cover the single-frame 64 MiB JSON string case. That path
streams the string back as multiple valid JSON string response frames and keeps
the compiled module's linear memory below a 512 MiB cap.

> If you don't have a WASI runtime installed, you can still confirm the module
> is valid the same way the [`../wasi/README.md`](../wasi/README.md) Node
> snippet does — `WebAssembly.compile(readFileSync('out/nm_js2wasm_node_fs.wasm'))` — and
> drive it against js2wasm's own `buildWasiPolyfill()` for a JS-side
> round-trip.

## WASI 0.3

WASI 0.3 is part of the Component Model: streams, futures and `async func` belong to the
binary format, and a host runs other work while a program waits. `wasi-p3-component.mjs`
makes any of the hosts above a component of it, without compiling it again:

```bash
node scripts/wasi-p3-component.mjs out/nm_js2wasm_node_fs.wasm -o out/nm_js2wasm_node_fs.p3.wasm
printf '\x0d\x00\x00\x00{"ping":true}' |
  wasmtime run -W gc=y,function-references=y,tail-call=y,exceptions=y out/nm_js2wasm_node_fs.p3.wasm
```

The component asks its host for `wasi:cli` 0.3.0 only: no WASI 0.1, no JavaScript engine
inside. Any host with a 0.3.x release takes it; Wasmtime has had one since version 46. The
layer between, [`calls.wat`](../../scripts/wasi-p3/calls.wat), adds 11 KB and turns each
read and write into one on a stream of the host.

Measured on 2026-12-25 with [`bench-wasi.mjs`](./bench-wasi.mjs) (main at `756cc85d98`,
Wasmtime 52.0.1, Node.js 24.24.0, 4 cores of a 2.3 GHz Xeon; the middle one of three runs).
"Cold" is the time from the start of the process to the first answer, for a program
compiled ahead of time and, in brackets, one that Wasmtime compiles at the start. "Warm" is
the time from sending a message to having the whole answer.

| Host | | cold | warm, 100 bytes | warm, 8 MiB |
| --- | --- | --- | --- | --- |
| `node:fs` | WASI 0.1 | 6.9 ms (10.2) | 0.052 ms | 335 ms |
| | WASI 0.2 | 9.1 ms (11.7) | 0.054 ms | traps |
| | WASI 0.3 | 9.0 ms (11.8) | 0.082 ms | 324 ms |
| | Node.js | 64.7 ms | 0.040 ms | 57 ms |

- A small message costs 0.03 ms more on 0.3, a big one nothing.
- WASI 0.2 comes from the official adapter, which keeps its state in the memory of the
  program. The `node:fs` host grows that memory for a big message and overwrites it. The
  layer for 0.3 has a memory of its own.
- With 0.3, timers go off while a program waits for standard input. With 0.1 and 0.2,
  Wasmtime 52 returns from such a wait only when there is input. (So does Wasmtime 46 with
  0.3.)
- Against Node the 8 MiB of the `node:fs` host are slow for all versions: the time goes into
  copying the message byte by byte in WasmGC arrays, not into WASI.

## Deploy it: turnkey Chrome host recipe (#2812)

A Chrome Native Messaging host is a **single executable** the browser launches
per the host manifest. Getting from a js2wasm `.wasm` to that executable is four
steps: **compile → pick a runner → wrap it as the launched executable → wire the
manifest.** The [`make-nm-host.sh`](./make-nm-host.sh) helper does steps 3–4 for
the `wasmtime` and `bun` paths; the manual commands for both runners follow.

### 1. Compile the host

```bash
mkdir -p out
npx js2wasm examples/native-messaging/nm_js2wasm_node_fs.ts --target wasi -o out
# → out/nm_js2wasm_node_fs.wasm  (self-contained WASI P1 command module)
```

`--target wasi` alone inlines stdin/stdout to `wasi_snapshot_preview1.fd_read` /
`fd_write`, so the module needs no link step.

### 2. Pick a runner + wrap it as the launched executable

Chrome invokes the manifest `path` with **no predictable working directory**, so
the launched file must be executable and reference the `.wasm` by **absolute
path**. Each runner below is a validated way to produce that launched executable.

**A. `wasmtime` shebang script** — a text file Chrome executes directly. This is
the [`nm_js2wasm_node_fs.sh`](./nm_js2wasm_node_fs.sh) template; make it executable and
point its shebang at the absolute `.wasm` path:

```bash
#!/usr/bin/env -S wasmtime -W gc=y,function-references=y,tail-call=y,exceptions=y /ABS/PATH/out/nm_js2wasm_node_fs.wasm
```

Use exactly these `-W` proposals (GC, typed function references, tail calls,
exception handling) — the flags the WasmGC codegen relies on. **Do not** use
`-W all-proposals=y`: it also enables stack-switching, which wasmtime 44–46
reject at module load, so the host exits before running. `wasmtime` must be
installed (<https://wasmtime.dev>).

**B. `bun -b` shebang script** — Bun runs a WasmGC module directly; the required
proposals are on by default, no flags:

```bash
#!/usr/bin/env -S bun -b /ABS/PATH/out/nm_js2wasm_node_fs.wasm
```

> **Deno note:** `deno run out/host.wasm` on a `--target wasi` module does **not**
> work: Deno loads a bare `.wasm` as a WASM ES module and leaves
> `wasi_snapshot_preview1` unresolved.

The [`make-nm-host.sh`](./make-nm-host.sh) helper emits runner **A** or **B** plus
a matching manifest in one step:

```bash
examples/native-messaging/make-nm-host.sh \
  --wasm out/nm_js2wasm_node_fs.wasm \
  --name com.example.host \
  --origin chrome-extension://YOUR_EXTENSION_ID/ \
  --runner wasmtime          # or: --runner bun
# → out/com.example.host.runner.sh  (chmod +x, absolute paths)
# → out/com.example.host.json       (manifest, absolute path → the runner)
```

Smoke-test any runner with a framed request (the 4-byte `\x0d\x00\x00\x00`
prefix declares a 13-byte `{"ping":true}` body) — every runner returns the
**byte-identical** framed echo:

```bash
printf '\x0d\x00\x00\x00{"ping":true}' | ./out/com.example.host.runner.sh
# stdout: <0d 00 00 00> {"ping":true}
```

### 3. Wire the manifest to the runner

The host manifest's `path` must be the **absolute** path to the runner from
step 2:

```json
{
  "name": "com.example.host",
  "description": "js2wasm Native Messaging host",
  "path": "/ABS/PATH/out/com.example.host.runner.sh",
  "type": "stdio",
  "allowed_origins": ["chrome-extension://YOUR_EXTENSION_ID/"]
}
```

Then install the manifest into Chrome's per-platform `NativeMessagingHosts`
directory and connect from the extension — both detailed in
[Wire it into the browser](#wire-it-into-the-browser) below (the manifest
**filename** must equal the `name` field).

## Wire it into the browser

1. **Build** `out/nm_js2wasm_node_fs.wasm` (above) and make sure `nm_js2wasm_node_fs.sh` is executable
   (`chmod +x nm_js2wasm_node_fs.sh`).

2. **Edit `nm_js2wasm_node_fs.json`**:
   - `path` → the **absolute** path to `nm_js2wasm_node_fs.sh` (browsers require an absolute
     path and does not set a predictable working directory), and make sure the file is
     set to executable.
   - `allowed_origins` → `chrome-extension://YOUR_EXTENSION_ID/` for the
     extension that will connect. Find the ID on `chrome://extensions` with
     Developer mode enabled after installing the unpacked Web extension.

3. **Install the manifest** in the per-platform location Chrome scans:

   | Platform | Manifest location                                                                                                                                     |
   | -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
   | Linux    | `~/.config/google-chrome/NativeMessagingHosts/nm_js2wasm_node_fs.json`                                                                                |
   | macOS    | `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/nm_js2wasm_node_fs.json`                                                            |
   | Windows  | a registry key `HKCU\Software\Google\Chrome\NativeMessagingHosts\nm_js2wasm_node_fs` whose default value is the absolute path to the manifest `.json` |

   The manifest **filename** must match the host `name` field
   (`nm_js2wasm_node_fs`). On Windows, `nm_js2wasm_node_fs.sh` won't run directly —
   use a `run.bat` (`@echo off` + `wasmtime "%~dp0out\nm_js2wasm_node_fs.wasm"`) and point
   `path` at the `.bat`.

4. **Connect from the extension.** With the `nativeMessaging` permission in the
   extension manifest:

   ```js
   const port = chrome.runtime.connectNative("nm_js2wasm_node_fs");
   port.onMessage.addListener((msg) => console.log("from host:", msg));
   port.onDisconnect.addListener((_) => {
     console.log("host disconnected");
     if (chrome.runtime.lastError) {
       console.log(chrome.runtime.lastError);
     }
   }
   port.postMessage({ ping: true });
   ```

   The browser handles the 4-byte length framing on its side; the host sees the
   raw bytes on stdin and produces correctly framed bytes on stdout via
   `process.stdout.write` (a `Uint8Array` prefix + the JSON body).

## Reference hosts in other runtimes

The protocol shape here mirrors the runtime-comparison examples collected at
[guest271314/native-messaging-webassembly](https://github.com/guest271314/native-messaging-webassembly):
`nm_assemblyscript.ts`, `nm_javy.js`, and `nm_qjs_wasi.js`. They are useful for
seeing the full length-prefixed read/write loop in runtimes that already expose
raw-byte stdio.
