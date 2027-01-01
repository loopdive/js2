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
  `"wasi"`, and `process.cwd()` starts at `/` unless a child launch specifies a directory.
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

With the Node WASI library, `process.chdir(directory)` selects a directory inside the
guest's filesystem. It follows symlinks before updating `process.cwd()`. Failed changes
leave the previous directory in place. Relative file operations use that directory,
including both paths of a rename. Relative symlink targets stay relative to the link.
The host process keeps its working directory.

### Requiring files copied inside the guest

A WASI project can register CommonJS and ES module sources that its code copies or writes
to paths discovered at runtime. List the template files relative to the project root.

```js
const result = await compileProject("app/main.cjs", {
  target: "standalone",
  platform: "node",
  environment: "wasi",
  resolve: {
    projectRoot: "app",
    guestCommonJs: ["templates/task.cjs", "templates/helper.js", "templates/state.mjs"],
  },
});
```

The compiler checks each file against the project boundary and compiles its
wrapper once per distinct source. The option grants no filesystem access.
Use the command's preopens to supply files for `fs.copyFileSync`. A guest
`require` can then load a copy under its new filename. Relative dependencies
and `node_modules` searches start at the copy. A matching cache entry wins
until eviction. The next load reads the file again, and an unregistered
JavaScript body stops the command. JSON is parsed as data.

For bare package names, the guest applies Node's `exports` rules before
legacy `main` and `index` lookup. The nearest package scope supplies
self-references and `#` specifiers from `imports`. Targets can select
CommonJS, ES module or JSON files. A CommonJS request uses Node's
`require` conditions. A static ES import uses the `import` conditions,
including when a package re-exports a dependency or forwards a `#` alias.
Ordinary linked dependencies keep their build-time resolution.

A registered module can call `createRequire(import.meta.url)` from
`node:module`. The resulting function uses the copy's location for relative
requests, `resolve()` and `resolve.paths()`. Its synthetic parent shares the
command's CommonJS cache. Only builtins included in the program can load.

Static imports in registered ES modules and guest `import()` calls can
use JavaScript and JSON `data:` URLs known at build time. JSON requires
`with { type: "json" }`. The compiler decodes percent escapes and base64
once per body. Distinct fragments give distinct module instances. A new
JavaScript body supplied at runtime cannot be compiled by the guest.

Register each ES module with its original extension. Synchronous `require`
loads `.mjs` sources and `.js` sources with ES module syntax. Relative
imports need an exact filename. Named imports and re-exports read live
bindings. The ES module cache uses the resolved file URL and survives
deletion of a CommonJS cache entry. A dependency with top-level await
causes `ERR_REQUIRE_ASYNC_MODULE` before evaluation.

CommonJS cycles can read partial exports. ES modules can refer back to
other ES modules in the same graph through live bindings. A synchronous
`require()` that closes a cycle across the two loaders can instead throw
`ERR_REQUIRE_CYCLE_MODULE`. For example, this happens when a CommonJS
file requires an ES module that imports the executing CommonJS file.
`require.resolve()` still returns the path without evaluating the file.

Dynamic `import()` in a registered copy resolves from its guest filename.
CommonJS project files can also use dynamic imports to reach guest copies.
Literal requests already resolved by the project stay on the linked path.
A dynamic request uses the package's import conditions, including when it
starts in CommonJS. It returns the ES namespace even if `require()` exposes
a different value through the `"module.exports"` export.

Resolving a URL and loading a module are separate operations. For example,
`import.meta.resolve("node:unknown")` returns the URL. Importing it or
passing it to `require()` throws `ERR_UNKNOWN_BUILTIN_MODULE`, while
`require.resolve()` throws `MODULE_NOT_FOUND`. A real builtin still needs
to be linked. Unsupported protocols such as `https:` produce
`ERR_UNSUPPORTED_ESM_URL_SCHEME` on import without making a network request.

The ES loader checks the URL extension before validating import attributes.
An unrecognized extension such as `.xyz` produces `ERR_UNKNOWN_FILE_EXTENSION`.
CommonJS can load a registered JavaScript body under such a filename.
For ES imports, extensionless files and dotfiles such as `.hidden` follow
the nearest package type. These rules do not provide a native addon loader.

A call to `import()` links the module graph before it returns a promise.
Requiring a pending ES module or one of its pending ES dependencies can
throw `ERR_REQUIRE_ESM_RACE_CONDITION`. Await the import before requiring
the same file. Modules with top-level await still require asynchronous
loading.

The guest remembers successful ES resolutions by parent URL, specifier
and import attributes. Repeating the same successful import can therefore
return its namespace even after the guest removes the file. A missing file
can be created and imported on a later attempt. This includes JSON supplied
at runtime by a CommonJS entry.

For example, after copying registered templates to `work` in the guest,
a CommonJS entry beside that directory can run the following code.

```js
async function readState() {
  const { count } = await import("./work/state.mjs");
  const { default: data } = await import("./work/data.json", {
    with: { type: "json" },
  });
  return [count, data];
}
```

Concurrent imports of a URL share evaluation. An importing module waits
for asynchronous dependencies before executing its body. A synchronous
`require()` of a graph with top-level await still fails after the import
has settled. Dynamic import does not compile new JavaScript in the guest.

Inside a registered ES module, `import.meta.resolve(specifier)` returns
a URL relative to that module's guest location. Resolution alone can name
a missing relative file. Importing it throws `ERR_MODULE_NOT_FOUND`.
Package export restrictions apply to both operations.

Import JSON with `import data from "./data.json" with { type: "json" }`.
For a plain file URL, the default export shares its value with the
CommonJS cache. A query string or fragment gives that URL its own value.

A barrel can use `export * from` to forward live bindings. Star exports
exclude `default`. An explicit export wins, and two paths to the same binding
are unambiguous. A conflict between different bindings removes the name
from the namespace. A named import of that conflict throws a syntax error.
For CommonJS dependencies, the compiler extracts named exports from source
and the guest follows re-exports relative to the copied files.

Custom conditions, native addons, experimental text imports and arbitrary
new JavaScript are outside this mechanism.

### Starting WASI commands from Node's child_process

The Node runner can grant a command permission to start a fresh instance of
itself and other precompiled commands. Program names in this first example are absolute
guest paths. The host selects Wasm bytes by exact name and never opens a file
specified by the guest.

```js
import { runCommand } from "@loopdive/js2/threads";

process.exitCode = runCommand(binary, {
  args: ["/app.js"],
  selfSpawn: "/bin/js2",
  childPrograms: new Map([["/jobs/worker.js", workerBinary]]),
});
```

With the WASI Node library this sets `process.execPath` and `process.argv[0]` to
`/bin/js2`. When the build includes Node's `child_process`, the command can start
itself by `spawn`, `execFile`, `fork` and their synchronous forms, as in
`spawnSync(process.execPath, [process.argv[1], ...args])`: with pipes, `"ignore"`,
`"inherit"` and for `fork` a channel for messages in JSON. Programs outside the grant return
ENOENT for an unknown executable, including the shell used by exec.
A registered job uses the same executable with its guest filename, as in
`spawnSync(process.execPath, ["/jobs/worker.js", ...args])`.
This grant does not add modules to a build.

For Node's CommonJS `-e` and `--eval`, register the absolute guest working
directory, the exact options through the source and a compiled command.

```js
const source = "console.log(require('./value.cjs'))";
const childEvaluations = [{ cwd: "/jobs", execArgv: ["-e", source], binary: evalBinary }];
```

Build `evalBinary` with `compileProject("/src/demo/jobs/[eval].cjs", ...)`
using the Node WASI target, `resolve.projectRoot` set to `/src/demo` and
`resolve.commonJsEval` set to `source`. The virtual file anchors relative
lookups. No script is created. The test runner's `nodeCommands` accepts
`{ cwd, execArgv }` alongside script paths and builds both images, including
the selected package map when the build host supports it. The launcher
uses the registered bytes only. Additional arguments become guest
`process.argv` values. Omit the child tables for self-execution alone.

For CommonJS scripts, `nodeCommands` accepts a fifth argument with `execArgv`
and `env`. The command-line runner also reads the entry's `// Flags:` and
`NODE_PRESERVE_SYMLINKS=1`. The default loader follows symlinks before
selecting dependencies. With `--preserve-symlinks`, a linked dependency
keeps its logical filename, lookup base and cache key. The entry uses its
physical filename unless `--preserve-symlinks-main` is set separately.
`process.argv[1]` still names the requested script. The entry and its
target must both be in the project.

These flags select the linked graph. Use them when building the command.
Changing the environment of a previously compiled graph cannot relink it.
Named children use their own default options. Eval children can include
the dependency switch in their registered argument vector.

For a script started with a relative name, a working directory or symlink
switches, register the invocation in `childScripts`. For example, both
registrations below use the same graph with preserved dependency paths.

```js
const script = "./linkscript.js";
const cwd = "/jobs";
const childScripts = [
  { cwd, script, execArgv: ["--preserve-symlinks"], binary: linked },
  { cwd, script, preserveSymlinksEnv: true, binary: linked },
];
runCommand(binary, { args: ["/app.js"], selfSpawn: "/bin/js2", childScripts, allowAsyncSpawn: true });
```

Pass the same entries without `binary` to `nodeCommands` to link them.
The runner matches the guest directory, exact switches,
script spelling and whether `NODE_PRESERVE_SYMLINKS` is `1`. Options after
the script are data. The guest sees its absolute script path in `argv[1]`,
its own `execArgv` and its registered `process.cwd()`. Script and eval launches without
an explicit `cwd` inherit the parent's current guest directory. This does not grant
access to the directory. A newly created script or symlink cannot add a
new graph at runtime.

`spawnSync` and `spawn` share the registry. Additional registered programs started asynchronously require
`allowAsyncSpawn: true` and use separate pipes for stdout and stderr.
The parent can opt into loopback connections with `allowChildTCP`. For these
connections `maxChildren` defaults to four and each child has a 30-second limit.

A command can use `createRequire` from `node:module` with a finite set of
absolute guest filenames or file URL strings. A trailing slash selects
`noop.js` in that directory. Each call creates a new parent and shares
the command cache. The linker handles direct calls and local constants.
The program evaluates the original address and request expressions.
Unlinked values stop the command. No host code is loaded at runtime.

For maps inside the project, a linked CommonJS request can throw
`ERR_PACKAGE_MAP_INVALID`, `ERR_PACKAGE_MAP_EXTERNAL_FILE` or
`ERR_PACKAGE_MAP_KEY_NOT_FOUND` in the guest. The first request that
uses a malformed map gets the parse error. Later requests see an empty
map. ESM resolution errors and unsupported loader failures stop the build.
For a map created at runtime, add `packageMap: { filename, source }`
to the eval registration. Supply its canonical absolute guest filename and
exact UTF-8 text at link time. Relative package URLs use that filename as
their base. Packages must already exist inside the project. The map and
its symlinks need only exist in the parent's mounted filesystem at launch.

Multiple versions can share a command. The WASI parent reads the current
map through its preopens and sends the resolved path and text over the
command port. The entire JSON request must fit in 64 KiB. An unknown
version or unreadable file denies the launch. The snapshot selects among
granted images and does not authenticate the parent. Registrations without
a snapshot keep their link-time resolution and need no filesystem grant.

Compile the entries separately with the same `resolve.projectRoot` option in
`compileProject` to make the paths of sibling files agree across commands.
For example, setting the root to `/src/demo` gives `/src/demo/jobs/worker.js`
the guest name `/jobs/worker.js`. An explicit root must contain each entry
after resolving symlinks. This option assigns names and grants no filesystem
access to the Wasm program.

The child receives its own arguments and guest environment, no preopened
directories and no permission to start another copy. Its stdin is empty unless the
command gives it a stream. The standard broker accepts up to 64 concurrent children,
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
`node scripts/component-model/wasi-p3-component.mjs program.wasm -o program.p3.wasm`.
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
