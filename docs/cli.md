# CLI Reference

`js2` compiles a TypeScript or JavaScript entry file to a native executable by default.
Building it requires clang 15 or newer. Use `js2 --standalone` or `js2wasm` for a
standalone WebAssembly GC module. The library API retains its WebAssembly default.

```text
Usage: js2 <input.ts> [options]
       js2wasm <input.ts> [options]
```

For the installed version, check `js2 --help`. See [Getting started](getting-started.md) for examples.

## Memory

A bundle of a megabyte needs about 9 GB while it is compiled. Node stops a
process at 2 to 4 GB, so for an input file of 200,000 characters or more
`js2wasm` starts itself again with a heap of three quarters of the machine's
memory. To choose the limit yourself, set it in megabytes:
`NODE_OPTIONS=--max-old-space-size=6000 js2wasm bundle.js`. For a program of
many small files, set it when Node reports `JavaScript heap out of memory`.

## Output files

Both commands write to the current directory or `--out <dir>`. A bare `js2 app.ts`
writes `app` (`app.exe` on Windows), just like [`--native`](#--native).
For scripts that expect `.wasm`, add `--target standalone` or use `js2wasm`.
Module options such as `--emit-wat`, `--wit`, `--component` and `--host-bridge`
also select WebAssembly. `--wat` and `explain` print to stdout instead.

### WebAssembly output files

| File | Default | Change with |
|------|---------|-------------|
| `<name>.wasm` | always | (binary is always emitted unless `--wat` is passed) |
| `<name>.wat` | no | enable with `--emit-wat` |
| `<name>.d.ts` | yes | omitted with `--no-dts` or `--component` |
| `<name>.imports.js` | yes | omitted with `--component` |
| `<name>.wit` | no | `--wit` or `--wit-package` |
| `<name>.performance.json` | when a report is available | disable with `--no-performance-report` |

## Output flags

### `-o, --out <dir>`

The CLI creates the output directory if needed. The input basename determines
the output filenames. `--out=<dir>` also works.

```bash
js2 src/main.ts --target standalone -o dist/
```

### `--regexp-link separate` and `--regexp-link static`

```sh
js2wasm example.ts --target standalone --regexp-link separate -o dist
```

On standalone WasmGC and Linear Memory, the compiler turns eligible RegExp
literals into Wasm functions. A program with no RegExp, or only direct matchers
with no need for a safety search, produces just `example.wasm` as executable code.
With `separate`, the runtime pattern compiler, interpreter and linear safety search
go into `example.regexp.wasm` only when needed. Ship the pair from the same build.
Its types, memory and function table are specific to the program. Editing the
source can change whether a companion is necessary. Use a clean output directory.

```js
import { instantiateFromUrl } from "./dist/example.imports.js";

const regExpModule = await (await fetch("./dist/example.regexp.wasm")).arrayBuffer();
const { instance } = await instantiateFromUrl("./dist/example.wasm", {}, { regExpModule });
```

The example above is for a build that emitted a companion. Omit the fetch and
the third argument for single-file builds. With the compiler API, pass
`regExpLink: "separate"` to `compile`. Where the result has a `regExpModule`, give it to
`linkRegExpModule(instance, result.regExpModule)` from `@loopdive/js2/runtime` as the first thing after instantiation.
Matching runs entirely in Wasm.

The default `static` keeps a single deployable binary. Use it with hosts that
start a Wasm file directly. Separate linking requires an import-free standalone
IR program and introduces some additional code for linking.

### `--library-link <whole-program|static|dynamic>`

How a program gets js2's own libraries: `console`'s printing of objects, timers,
the web platform's classes such as `URL` and `Response`, `Intl` and `Temporal`. `--library-link=<m>` also works.

| Value | Build | File | Speed of the program |
|-------|-------|------|----------------------|
| `whole-program` (default) | Compiles and optimizes the libraries with the program. | One, the smallest in total. | The fastest. |
| `static` | Puts a library that was compiled before into the module. | One, 2 to 5 MB, about 11 MB with `Intl` or `Temporal`. | Slower. |
| `dynamic` | Writes that library beside the program. | A small one per program, and one library, often of 2 to 3 MB, more with `Intl` or `Temporal`, for all of them. | As `static`. |

```sh
js2wasm example.ts --library-link dynamic -o dist
```

This writes `example.wasm` and `js2-library-<digest>.wasm`. The digest names the
library, so a program never starts on another one than its own. The optimizer
settings are not part of the name: builds with other settings write other bytes
under it, which work with all of these programs.
Programs built by the same js2 name the same file where they need the same library
(there is one for printing objects, one that also has timers and web classes, and so
on), so a page or a server loads and
compiles it once. Each program gets an instance of its own: what one does to
`Array.prototype` no other program sees.

```js
import { instantiateFromUrl } from "./dist/example.imports.js";

// Loads js2-library-<digest>.wasm from the same directory.
const { instance } = await instantiateFromUrl("./dist/example.wasm");
```

`instantiateBytes` takes the bytes of the library as `options.libraryModule`. With the
compiler API, pass `libraryLink: "dynamic"` to `compile`. The result has the library as
`libraryModule`, and `result.importObject` holds it already, a new instance each time. For
imports of your own, which a program that asks for the time needs, call
`linkLibrary(result.libraryModule, imports, result.imports)` from `@loopdive/js2/runtime`
before each start.

The npm package brings these libraries; `--cache-dir` says what each has. With the
optimizer on, the first `dynamic` build optimizes the library too, which takes some
seconds, and keeps it in the cache directory. A program that needs no library, or more
than one has, or one with WASI, linear memory, a source map, `--emit-wat`, `--regexp-link separate`,
`--js-string-builtins`, `--freeze-built-ins`, `--guard-keys` or `--hide-time`, is
compiled whole. With `dynamic`, a warning says so. Only `static` puts a WASI
command that uses more of Node on a library (see `--cache-dir`).
`--explain` and `--cpu-profile` always compile whole. Builds for development use
`static` where you don't choose (see `--cache-dir`).

On Linux, `--native --library-link static --cache-dir <dir>` makes an optimized executable on
libraries that clang compiled once: after the first build, which takes one to two minutes longer, a
small program that prints objects builds in about 60 % of the time. Larger programs, such as those of
Octane, mostly take longer to build than without the option. Binaryen does not run, and functions of the
program are not optimized together with those of the library: three Octane programs ran 1.25 to 1.75
times as long as compiled whole. With
`--native-webgpu`, `--train` or a profile the program is compiled as without the option.

### `--package-link <whole-program|static>`

How a program gets its npm packages. `--package-link=<m>` also works.

| Value | Build after an edit | File |
|-------|---------------------|------|
| `whole-program` (default) | Compiles and optimizes the packages again, with the program. | The smallest. |
| `static` | Compiles only the part that has the edit, and joins it with the finished others. | Several megabytes larger. |

```sh
js2wasm example.js --package-link static -O0
```

js2 cuts the program where its packages begin and end, in the order the files run. Each part is
compiled on js2's compiled libraries (`--library-link static`), kept in the directory of `--cache-dir`,
or without that option in the cache directory of the system, and used by every program that has the
same part. Imports keep their meaning. While the packages start,
the global object has a property `__js2ProgramParts` that a list of all its properties shows; it is
gone before the program's own last part runs. Between two parts js2 optimizes nothing: a call from one
to the other is as slow as a call of an unknown function, and a report on slow code covers only the last part. So a linked build is for quick
edits, not for shipping: Acorn parses about 9 times slower linked than compiled whole for WasmGC, and about 4.5 times
slower for linear memory. `-O0` leaves out Binaryen, which would
optimize the joined program as a whole and take most of the time that linking saves.

A module of more than about 375,000 characters, such as a bundle, is cut into parts too, unless it uses a direct `eval`,
`with`, decorators, `import.meta` or a top-level `using`, or changes an exported variable late. A bundle of CommonJS packages
has its code in a few large functions, which stay whole. After an edit of such a file all its parts are compiled again.

The command compiles parts in several threads at the same time, as many as the computer has processors and free memory
for. For WasmGC it compiles the last part meanwhile.

This works for WasmGC (`--target standalone`) and for linear memory (`--target linear`), where the finished parts are kept
before their objects get addresses. No library for linear memory is shipped, so the first such build on a computer
compiles it, which takes about half a minute; it is kept for all later ones. A program for WASI is compiled whole. A program is also compiled whole, with a
warning that names the reason, where a module awaits at its top
level, loads another by `import()` or imports it with a phase or an attribute, and where the program needs what a compiled library does not
have, such as QuickJS. Parts stay together where modules import each other, or where a package assigns an exported
variable after it started. With the compiler API, pass `packageLink: "static"` to `compileProject`.

### `--wat`

Emit only the WebAssembly text format to stdout. No `.wasm` / `.d.ts` /
`.imports.js` are written. Useful for inspecting codegen.

```bash
js2wasm add.ts --wat | less
```

### `--emit-wat`

Also write `<name>.wat`, the module as text, beside the other files. Up to
0.71.0 every build wrote it. It is off now, because the text of a large program
costs time, memory and disk space.

### `--no-wat`

The default. It undoes an earlier `--emit-wat` on the same command line, and
scripts that pass it keep working.

### `--no-dts`

Skip the `<name>.d.ts` output.

### `--component`

Write a WebAssembly component to `<name>.wasm`. For a library, install TypeScript 5.9 to resolve the public types. The optional
package jco supplies wasm-tools and the WASI adapter for component builds.

```bash
npm install --save-dev typescript@5.9.3 @bytecodealliance/jco@1.17.6
js2wasm api.ts --component --wit-package demo:api@1.0.0 -o dist
npx jco wit dist/api.wasm
```

For example, this `api.ts` exports `greet-all: func(names: list<string>) -> string`.

```ts
export function greetAll(names: string[]): string {
  return "Hello " + names.join(", ");
}
```

A standalone component exposes the entry module's functions, including re-exports.
The host must support the Component Model and the core WasmGC features used by js2.
The host supplies the WIT imports. Ordinary values are copied at the boundary.
Names become kebab-case. Name collisions and unsupported signatures fail the build.

| TypeScript | WIT |
|---|---|
| `number`, `boolean`, `string`, `void` | `f64`, `bool`, `string` (canonical UTF-16), no result |
| Number aliases `s8`, `s16`, `s32`, `u8`, `u16`, `u32`, `f32` | Corresponding integer or float type |
| BigInt aliases `s64` and `u64` | `s64` and `u64` |
| `type char = string` | `char`, exactly one Unicode scalar |
| `T[]`, `Array<T>`, fixed tuple `[A, B]` | `list<T>`, `tuple<A, B>` |
| `T \| null` or `T \| undefined` | `option<T>` |
| Plain object type with required fields | `record` |
| String literal union | `enum` |
| Boolean fields in an interface marked `/** @witFlags */` | `flags` |
| Union of `{ tag: "name", val: T }` or `{ tag: "name" }` cases | `variant` with up to 256 cases |
| Two cases tagged `"ok"` and `"err"` | `result`, with the success payload first |
| `Own<File>`, `Borrow<File>` | Resource `file`, `borrow<file>` |
| `Promise<T>` return type | `async func` returning `T` |
| `WitFuture<T>`, `WitStream<T>` | `future<T>`, `stream<T>` |

Declare aliases explicitly, for example `type u32 = number` or `type s64 = bigint`.
Signed aliases also accept the `i` prefix. Keep the annotations on the public
parameters and results. The checker erases numeric aliases during inference.
Use fixed signatures. Recursive types, overloads, optional arguments and mixed
untagged unions cannot be exposed.

For an exported `result`, a throw or rejected promise selects `err`. A string
payload uses `String(error)`. For other payloads, throw a value of the declared
type. Uncaught errors without a result type trap.

#### Host functions and resources

Mark an ambient function in the entry module with `@witImport`. Without a name
the function is a direct world import. To group functions, give the interface
name or a qualified name such as `acme:tools/env@1.2.3`.

```ts
/** @witImport env */
declare function shout(text: string): string;

export function greet(name: string): string {
  return shout("Hello " + name);
}
```

Host resources are opaque. Declare a distinct interface for each resource,
then use `type Own<T> = T` and `type Borrow<T> = T` on the boundary.
A function can return an owned handle, pass it to another function, or
let the adapter drop it at the end of the call. Borrowed handles expire
at the end of the call. A borrow cannot be returned or moved. Keep all operations on the same
resource in one interface.

To implement a resource inside the component, mark its interface
with `@witResource`. The compiler puts the resource and the public
functions together in the exported `objects` interface. A host can
keep the object alive across calls, then release it. For example,

```ts
/** @witResource */
interface Counter { n: number }
type Own<T> = T;
type Borrow<T> = T;

export function make(n: number): Own<Counter> { return { n }; }
export function inc(counter: Borrow<Counter>): number { return ++counter.n; }
```

Another component can import `make` and `inc` with `/** @witImport objects */`
on each declaration and an opaque `interface Counter {}`. Link it with
`--component-link objects=counter.wasm`.

#### Async calls

An async function can await local promises and declared async imports.
The adapter drains the realm's promise jobs. For timers it waits on the
WASI Preview 2 monotonic clock and resumes the realm at the next deadline.
A cancelled timeout no longer wakes the component. `Date.now()` requests
the wall clock. The WIT lists the clock and poll interfaces in use, including
those of linked providers. The host must supply these interfaces.

```ts
export async function later(n: number): Promise<number> {
  await new Promise<void>(resolve => setTimeout(resolve, 10));
  return n + 1;
}
```

Timers run while the call is active. A promise that is still pending with
no job, host operation or alarm capable of waking it traps.

Declare a top-level endpoint with one of these interfaces.

```ts
interface WitFuture<T> { read(): T }
interface WitStream<T> { read(): T | undefined }

export async function source(): Promise<WitStream<number>> {
  let i = 0;
  return { read() { return i < 3 ? ++i : undefined; } };
}
```

A producer returns a reader from an async export. A consumer calls `read()`
once for a future or repeatedly until `undefined` for a stream. The adapter
transfers one item at a time. Use a runtime with Component Model async,
async builtins and stackful support. The integration tests use Wasmtime 44.
For a JavaScript host using jco, see `--component-jspi` below.

For a **WASI command**, `--target wasi --component` defaults to Preview 2.
Use [`--wasi-version`](#--wasi-version) to select the command format.

In the API, `await compile(source, { component: true })` returns the component
in `result.component`, its interface in `result.wit`, and the ordinary core
module in `result.binary`. Check `result.success` before using the bytes.
When WIT is extracted from a component, tools assign the outer names
`root:component` and `root`. The library's WIT file preserves the chosen names.

### `--component-jspi`

Use this option on **both** the provider and consumer when targeting
jco 1.17.6 and a JavaScript runtime with WebAssembly JS Promise Integration
(JSPI). It implies `--component` and emits `<name>.jspi.json` with the
transpiler settings. The component uses canonical UTF-8 for string copies
and synchronous WIT functions. JSPI suspends WebAssembly when an imported
function returns a promise. Use the default native async mode for WIT
`stream` and `future` endpoints.

```bash
js2wasm api.ts --component-jspi --wit -o dist
```

In the API, use `component: { jspi: true }`. The compiler returns the same
settings in `result.componentJspi`. For example, a host for an async
`shout` import and a `greet` export can use the following code with a
trusted local component. The component takes its imports from the host.

```js
import { bindComponentJspi } from "@loopdive/js2";
import { transpile } from "@bytecodealliance/jco";
import { readFile } from "node:fs/promises";

const settings = JSON.parse(await readFile("dist/api.jspi.json", "utf8"));
const { files } = await transpile(await readFile("dist/api.wasm"), {
  name: "api", instantiation: "async", base64Cutoff: 0, ...settings
});
const url = "data:text/javascript;base64," + Buffer.from(files["api.js"]).toString("base64");
const { instantiate } = await import(url);
const instance = await instantiate(file => WebAssembly.compile(files[file]), {
  env: { shout: async text => text.toUpperCase() }
});
const api = bindComponentJspi(instance);
console.log(await api.greet("Welt"));
```

Call `bindComponentJspi` once per instance. It queues overlapping calls
until the previous one settles. Each wrapped function returns a promise.
Separate instances can run in parallel. For timers, also supply the WASI
clock and poll interfaces, for example from the Preview 2 shim.

### `--component-link <name=file>`

Link another component at compile time. For the `greet` example above,
build a provider with `export function shout(text: string): string`.

```bash
js2wasm provider.ts --component -o dist
js2wasm greet.ts --component-link env=dist/provider.wasm --wit -o dist
```

The flag implies `--component`. Repeat it for each import. A direct import
binds to the matching exported function. A group binds to the provider's
exports. Use providers with no outstanding function imports. A shared file
is instantiated once. The linked WIT describes the resulting world.

The API accepts `{ component: { link: { env: provider.component } } }`.
Reusing the same `Uint8Array` shares one instance. For source with WIT imports,
the unwrapped core needs the private `bindings.invoke` adapter. Use
`result.component` to instantiate the linked application.

### `--wasi-version`

Select the command format with `--target wasi`. One build writes one `.wasm` file.
The optional peer `@bytecodealliance/jco@1.17.6` is needed for component builds only.

| Version | Output |
|---|---|
| `0.1` or `0.1.0` | Preview 1 core module with `_start` and `wasi_snapshot_preview1` imports. Default for `--target wasi`. |
| `0.2` | Preview 2 component using jco's command adapter (WIT 0.2.3). Same as `--target wasi --component`. |
| `0.3` | Preview 3 component using 0.3.0 interfaces for compatibility with later 0.3 hosts. |
| `0.3.0` through `0.3.3` | Preview 3 component with imports and `wasi:cli/run` pinned to that patch version. |
| `latest` | The newest version supported by this compiler (0.3.3). Resolved locally at build time. |

```bash
npm install --save-dev @bytecodealliance/jco@1.17.6
js2wasm main.ts --target wasi --wasi-version latest --wit -o dist
wasmtime run dist/main.wasm
```

Versions 0.2 and 0.3 imply `--component`. Add `--wit` to write the actual component
imports and exports. The adapter defines the world, so omit `--wit-package`.
WASI 0.1 has no component world and rejects both `--component` and `--wit`.

```ts
const result = await compile(source, { target: "wasi", wasiVersion: "0.3" });
if (!result.success) throw new Error(result.errors.map(e => e.message).join("\n"));
await writeFile("main.wasm", result.component!);
```

`result.binary` always contains the underlying core module on success.
See [WASI I/O](standalone-io.md#as-a-component-of-wasi-03) for the Preview 3 host requirements and supported calls.

### `--wit` and `--wit-package <p>`

Write the interface to `<name>.wit`. With a standalone library, `--wit` alone
keeps the ordinary core module and requires only TypeScript 5.9.
`--wit-package ns:name[@version]` implies `--wit` and overrides the default
`js2wasm:<input-basename>`. The API also accepts a world name.

## Optimization flags

Optimization is **on by default** (`-O3`): a bare `js2wasm build.ts` runs
Binaryen's `wasm-opt` over the compiled binary. If `wasm-opt` is not available
in your environment, the compiler emits a one-line warning and ships the
unoptimized binary — it never fails.

The compiler takes the first of these:

1. a `wasm-opt` that you put on PATH yourself;
2. the native build from the optional package `@wasm-opt/<platform>`, which npm
   installs with js2 on Node.js 24.14 or newer, on Linux and Windows (x64 and
   arm64) and on macOS (arm64). It uses all cores;
3. the `binaryen` package, if you installed it. It writes the same bytes on one
   core and takes 4 to 10 times as long.

> The default flip applies to the **CLI only**. The programmatic `compile()`
> API still defaults to no optimization (pass `{ optimize: 3 }` to opt in), so
> embedding js2wasm has no surprise behaviour change.

### `-O, --optimize`

Explicitly request optimization at the default level (`-O3`). Redundant now
that optimization is on by default, but kept for clarity and scripts.

```bash
js2wasm add.ts -O
```

### `--no-optimize`, `-O0`

Disable the optimizer and emit raw codegen output (the pre-default-on
behaviour). Useful for inspecting unoptimized codegen or for byte-stable
diffs.

```bash
js2wasm add.ts --no-optimize
```

### `-O1` .. `-O4`

Pick an explicit optimization level. `-O1` is fastest to compile; `-O4` is the
most aggressive. `-O3` is the default level used by bare `-O` and by default.

```bash
js2wasm add.ts -O2
```

A higher level is not always faster: on 20 test programs `-O4` made modules about 40%
larger than `-O3`, and on average they ran slower. To trade size for speed, use `--prefer`.

### `--prefer <fast|compact|quick-build>`

What to prefer where speed costs size; `--prefer=<p>` also works. Without it the
build keeps a balance.

| Value | Description |
|-------|-------------|
| `fast` | Copies more small functions into their callers. Larger and usually faster. |
| `compact` | Runs `wasm-opt -Oz` in place of the `-O` level. Smaller and slower. |
| `quick-build` | Leaves the optimizers out. Builds faster, for a program that runs once. |

The choice never changes what the program computes. With the `compile()` API it is
`{ prefer: "fast" }`, which also turns `optimize` on unless that is `false`.

```bash
js2wasm add.ts --prefer compact
```

### `--optimizer llvm`

With `--target linear`: LLVM optimizes the finished module, then `wasm-opt` does. The program is often
faster and larger, and the build takes longer. Memory, exports and imports stay the same.

It needs `clang` 18 or newer that can make WebAssembly (Debian and Ubuntu: `apt install clang`, macOS:
install `llvm` with Homebrew if the installed clang lacks the `wasm32` target). The variable `CC` names another one. Without such a clang the
build fails, as it does with `-O0`, `--prefer quick-build`, a source map or another target: LLVM is never left
out silently. `-O1` and `--prefer compact` choose LLVM's level too, all others are its `-O2`. With the `compile()` API it is
`{ target: "linear", optimizer: "llvm" }`, which also turns `optimize` on.

```bash
js2wasm app.js --target linear --optimizer llvm --prefer fast -O4 --cache-dir .js2-cache
```

With `--cache-dir`, js2 checks the selected clang and its effective arguments before reusing a finished build.
When only the data changes and the LLVM text stays identical, js2 can reuse clang's object and link it with
the new data. Custom compiler commands that js2 cannot identify skip both caches. A working clang with
WebAssembly support is still required.

## Target flags

### `--target <t>`

What kind of module to emit; `--target=<t>` also works.

| Value | Description |
|-------|-------------|
| `standalone` (default for `js2wasm`) | WasmGC without WASI. Programs can request host services such as clocks and timers. Same as `--standalone`. |
| `wasi` | WasmGC command using WASI 0.1 by default. See [`--wasi-version`](#--wasi-version) for components. |
| `linear` | Linear-memory module (no WasmGC). |

`web`, `node`, `deno` and `gc` name the former JS-host mode. It left `main` with
#8057 and lives on branch
[`js-host-mode`](https://github.com/loopdive/js2/tree/js-host-mode); naming one of
them is an error, and so are `--allow-fs` and `--host-accelerator`. Release 0.71.0
still has that mode and defaults to `web`, so pass `--target standalone` there.

```bash
js2wasm hello.ts --target wasi
```

To **run** the resulting `.wasm` — the exact Wasmtime `-W` proposal flags (and
the `all-proposals` caveat), plus `bun -b` and Deno — see the runtime matrix in
[Standalone I/O → Running the output across runtimes](./standalone-io.md#running-the-output-across-runtimes).

### `--beside-linear`

Writes `<name>.linear.wasm` and `<name>.linear.imports.js` beside the usual output: the same program for linear memory, as
`--target linear` makes it. Only with `--target standalone` or `wasi`. The two share the compile up to the
target's own steps, which saves up to nearly half of the time of two compiles. Some programs are compiled for linear memory on their own
all the same: those that export functions to JavaScript, because linear memory carries their texts in another way, and those that
gain from a step that only linear memory has, such as loops calculated in wide vectors. In the API: `besideLinear: true`,
and `result.linear`.

### `--beside-native`

Writes the program for this machine too, `<name>` without an extension, as [`--native`](#--native) makes it. Only with
`--target wasi`. With both options one call writes all three programs:

```bash
js2wasm app.js --target wasi --beside-linear --beside-native
```

`--native-cpu` counts for it too. `--native-webgpu` needs `--native`, because WASI has no graphics processor for the
other programs. In the API `besideNative: true` gives `result.native`, the module
that such a program is built from.

### `--standalone`

Shorthand for `--target standalone`.

### `--threads`

With `--target linear`: several threads run the iterations of a long loop where none of them needs
what another one stores. The host has to lend them, or the program runs alone and gets no faster:

```js
import { startHelpers } from "@loopdive/js2/threads";

const program = await WebAssembly.instantiate(await readFile("render.wasm"));
const helpers = await startHelpers(program); // one for each processor but the program's own
program.instance.exports.render(); // the same result, sooner
helpers.stop();
```

- No result changes. A loop that adds up decimal numbers stays on one thread, because their order counts.
- Loops that take less than about 0.01 ms stay on one thread too.
- A program with such a loop has a shared memory. On a web page that needs
  [isolation from other origins](https://developer.mozilla.org/en-US/docs/Web/API/Window/crossOriginIsolated): without
  it, some browsers do not load the program, and in the others nobody helps.
- `helpers.count` says how many threads help. It is 0 for a program without such a loop.

```bash
js2wasm render.js --target linear --threads
```

### `--ir`

js2 has one compiler. Until release 0.71.0 there was an older one beside it, the direct path, which `--no-ir` (`ir: false`)
chose. Both are an error now, and so is what only the older one had: `--link`, `--package-linking`,
`--utf8-storage`, `--allocator`, `--no-host-imports`, `--allow-host-imports`, and in the API `compileToObject`, `instantiateLinkedProject`, `abi: "c"` and the `linear*` options. 0.71 is the last release with it.

Where a program needs something js2 does not support yet, it stops with an error that names it and the place in the source.
That holds for:

- a program for a web page that uses `process` or `Buffer`, unless a `typeof` test guards the use. Any other program that
  uses one of them gets Node's own;
- a `declare function` the program calls, and an import of a module that is not
  part of the program. Of Node's modules `path`, `path/posix` and `path/win32` work:
  they come from Node's own library, which takes about 80 seconds to compile;
- an exported function that takes or returns something other than data, such as a
  callback.

Where only an installed package (a file under `node_modules`) needs it, the program compiles, with a warning that names
the package and the place: that code throws when it is reached. Many packages mention `window` or `MessageChannel` in
branches that never run outside a browser.

With `--ir` (`ir: true`) a program whose own code needs it compiles too, with a warning:
that code throws when it is reached, and that export is left out.

Timers, `queueMicrotask` and `performance.now()` work. Without `--target wasi` a waiting program returns to its host, so the page stays usable, and imports two
functions of `env`: `__monotonic_now()` answers a time in milliseconds that never goes
back, and `__wake_after(ms)` asks to call the export `__js2b_resume` once after that
time, instead of what it asked for before, or never where `ms` is `Infinity`.
`buildCompiledImports` has both; give it the instance by `imports.setInstance(instance)`.
An error that no code catches, in a timer or in a rejected promise, is thrown there and not
to whoever called the program. After an error in its start a program gets no further calls.
`unref()` is without effect on the host, which cannot tell whether other work is left: a
timer with it fires only while the program has others that wait. A script with timers is
compiled as a module.

A program that uses `crypto` gets its random numbers from its host's secure generator:
`random_get` under `--target wasi`, else the import `env.__random_bits()`, which answers a
whole number from 0 to 4294967295. `buildCompiledImports` has it, and fails on a host without
one. There is no other source: where the host answers anything else, the call throws.

Strings, arrays and objects cross the exports
through `wrapExports`, on `--target standalone` and `--target linear`. The raw
exports of the instance hold only functions that take and return numbers.

#### Worker

With `--target wasi` and `--native` (in the API with `environment: "wasi"`, also for `target: "linear"`) a program can
start others on threads of their own, as in Node:

```js
import { Worker } from "node:worker_threads";

const worker = new Worker(
  `const { parentPort, workerData } = require("node:worker_threads");
   parentPort.postMessage(workerData * 2);`,
  { eval: true, workerData: 21 },
);
worker.on("message", (value) => console.log(value)); // 42
```

- The compiler discovers constant eval strings and strings assembled before the program reads input.
- For WASI projects run by Node's `runCommand`, `compileProject` also links file entries such as
  `new Worker("./jobs/task.cjs", { workerData: 21 })`. Each embedded command has its own CommonJS cache.
  A relative filename starts at the guest working directory, initially `/`. For a program that calls
  `process.chdir("jobs")`, add `resolve: { workerDirectories: ["/jobs"] }` to link relative entries there too.
  An absolute filename starts at the guest root. Worker entries must stay inside the project after resolving symlinks.
- File Workers use the project's loader settings at build time. Their `env`, `argv` and `execArgv` are runtime data.
  Changing these values cannot relink dependencies. Files created only at runtime, URL objects and nested file
  launches are unsupported. Starting a Worker that has no embedded program throws.
- There are `Worker`, `parentPort`, `workerData`, `isMainThread`, `threadId` and `MessagePort`, with `postMessage`,
  `terminate`, `ref`, `unref` and the events `message`, `error` and `exit`. A `SharedArrayBuffer` is shared, other data copied.
  What a worker throws arrives as an `Error` with the same name and message, whatever it was.
- A native program runs each `Worker` in a process of its own.
- The `.wasm` file needs a host that starts threads. In Node `runCommand` is one:

```js
import { readFileSync } from "node:fs";
import { runCommand } from "@loopdive/js2/threads";

process.exitCode = runCommand(readFileSync("app.wasm"), { args: ["app"], env: process.env });
```

#### Temporal and Intl

A program that names `Temporal` or `Intl` gets it, compiled from js2's own library, on every
target. No option is needed, and a program that names neither stays as small
as it was. It adds 1 to 3 MB before the optimizer and 10 to 30 seconds to the build, on
`linear` about a minute. A program
that reads the time gets the clock from its host: `buildCompiledImports(result, { dateNow: Date.now })`.

`Intl` has all its constructors, with English and the languages whose tags are strings of the
program, such as `"de"` in `new Intl.NumberFormat("de")`: Arabic, Chinese (simplified and
traditional), French, German, Hindi, Indonesian, Italian, Japanese, Korean, Manx, Polish,
Portuguese (Brazil and Portugal), Russian, Serbian, Slovenian, Spanish and Thai, and English of
the US, Britain and India. For any other language it uses English, as the standard says for a
locale without data, and `resolvedOptions().locale` answers `en-US`. A warning names each place
that asks for a language without data, and the first whose language is known only at run time.
To support a choice of languages, spell their tags: `const LANGUAGES = ["de", "fr"]`.
A development build on the compiled library (see `--cache-dir`) has all these languages, whatever
the program spells, and `toLocaleString` always answers as `Intl` does; the warnings hold for the
build without it.

TypeScript has no types for `Temporal` yet: its values are `any` in the program.

What it does not do yet:

- It refuses some programs, with an error that names the place.
- Code it cannot compile is a warning. The program still builds, and that code
  throws an `Error` when it is reached, which `catch` sees: `Not supported by
  js2: RegExp literal has no provider (main.ts:3:10)`. Some operations, such as
  `JSON.stringify` of a `Date`, throw without a warning because it depends on the
  value. A few gaps in the built-in functions still stop the program.
- An error that leaves a function which takes and returns only numbers, or the
  top level of the module, reaches JavaScript as a `WebAssembly.Exception`
  without a message.
- It lacks `.cts` files.
  `--target linear` alone does not select WASI. For a command using linear
  memory, pass `{ target: "linear", environment: "wasi" }` to the [API](compiler.md#output-and-execution).
- In the API it lacks `safe`, `hardened`, a named `tsconfig` and the script goal.
- It checks types with fixed settings: of a `tsconfig.json` next to the files only
  `paths` and `baseUrl` are read, to find imported files.
- Exported values that are no functions are left out, with a warning.
- A function whose result you declare as `number` or `boolean`, or that is called
  without `wrapCompiledExports`, answers a number even where it returns something
  else: `NaN` for a string.
- `eval` and `Function` with a text that is known only at run time put QuickJS into the module ([limits](run-time-code.md)).
- `TextDecoder` knows UTF-8, UTF-16LE and windows-1252 (also called Latin-1) and refuses
  other encodings with a `RangeError`, as the standard does for unknown ones.
- A standalone program using `Date.now()` can import `env.__date_now`. Supply the clock through `buildCompiledImports(result, { dateNow: Date.now })`.
- With `--target wasi` a command also has the parts of `process` and `node:fs`
  used for [input and output](standalone-io.md#process-and-nodefs).

`--target wasi` makes a command. It runs the modules, then the exported
`main` if that takes no arguments and returns nothing or a promise of nothing.
`console.error` and `console.warn` write to the error stream. An error that nothing
catches, also one in a timer or in a rejected promise, is printed there and ends the
command with status 1. An exported function that a host calls first runs the modules and
`main` before it. A top-level `await` that nothing can end gives status 13, as in
Node.

### `--experimental-decorators`

The decorators of TypeScript files are TypeScript's older ones, as with
`"experimentalDecorators": true` in a `tsconfig.json`: a decorator gets the prototype or
the class, the key and the property descriptor, and parameters can have decorators. From
JavaScript: `{ experimentalDecorators: true }`. Without the option decorators are the ones
of the ECMAScript proposal, and code that is plainly written for the older ones is an
error. js2 does not write the types that `emitDecoratorMetadata` asks for.

### `--guard-keys`

`object[key]` finds only what the program stored. With a key that the source does not
spell, it never gives `__proto__`, `constructor`, `prototype` or a member of a built-in,
but `undefined`, and a store under `"__proto__"` makes an ordinary property. So data
such as `{"__proto__": {"admin": true}}` cannot change the objects that all code of the
program shares (prototype pollution). From JavaScript: `{ guardKeys: true }`.

- A key is spelled where a text stands in the brackets, or the name of a `const`, also an
  imported one, that is declared with a text: `o["constructor"]` and `o.constructor` work as
  always. A `let`, a member of an `enum` or of a namespace import (`N.K`),
  a default import and `const A = B` spell nothing.
- In a called method `object[key]()`, `key` may also be a parameter, where every call of its function passes a
  text: `first("toUpperCase")` for `function first(name) { return (s) => s[name](); }`. The function must
  be a declaration that is only ever called by its name, and must not be exported.
- An index, a Symbol, the own `length` and `name` of the program's functions, and methods of
  its own classes and prototypes work as always.
- A store under `"prototype"` of any function, also one without a prototype, fails: a
  TypeError in strict code.
- A program that picks a built-in by a computed name stops working: `list[method]()`,
  `Math[name]`, `globalThis[name]`, `error[name]` for `name`, also for what the program itself put on a built-in.
- `Reflect.get`, `Reflect.set`, `Object.assign` and the other functions of the language are
  not guarded, nor is code that names a built-in: `Array.prototype.x = 1` still works.

```bash
js2wasm main.js --guard-keys
```

### `--freeze-built-ins`

Freezes the built-ins before the program's own code runs: `Array.prototype`, `Object.prototype`,
`Function`, `Math`, `Promise`, the iterators' prototypes and all others. No code of the program, a
package it uses included, can then change what all its code shares. A write fails as on any frozen
object: a TypeError in strict code, nothing in sloppy code. From JavaScript:
`{ freezeBuiltIns: true }`.

- An object may still have its own property of a built-in's name: `o.toString = f`, `this.name = "MyError"`
  in a subclass of Error. With `Object.freeze(Object.prototype)` in JavaScript, both would fail.
- A program that extends or replaces a built-in stops working: a polyfill, `Array.prototype.last = …`.
- The global object takes new properties, but the built-ins on it cannot be replaced or deleted.
  Its prototype can be replaced, which adds or hides names that it inherits.
- The object that `setTimeout` returns cannot get its own property of a timer method's name (`timer.unref = f`).
- The globals that the program itself adds, and the objects that its modules share, are not frozen.

It can also make a program faster: js2 then calls the methods of strings, such as `charCodeAt`, without
looking them up. Freezing itself adds code to the program.

It goes well with `--guard-keys`, which keeps data from reaching a built-in at all.

A program that has to change built-ins first can freeze them later, by calling `lockdown()`:
[`lockdown` and `harden`](hardened-javascript.md).

```bash
js2wasm main.js --freeze-built-ins --guard-keys
```

### `--reach`, `--accept-reach <file>`, `--check-reach <file>`

What the code of each npm package in the program can reach: network, files, environment, global variables, built-ins, and
`unknown` where js2 cannot tell. `--reach` prints the list and `--accept-reach` also writes it to a file; neither builds
anything. `--check-reach` stops the build with status 1 where a package reaches more than the file says. Give all three
the options of the build. What the list covers, and what it does not:
[What each npm package can reach](package-reach.md).

```bash
js2wasm main.js --accept-reach js2-reach.json
js2wasm main.js --check-reach js2-reach.json
```

### `--omit-function-source`

Leaves the source text of the program's functions out of the module. Every function converted to a string is then
`function () { [native code] }`, which the language allows. From JavaScript: `{ omitFunctionSource: true }`.

Without the flag, js2 already leaves the texts out of a program that holds no code that can convert a function to a
string. One `String(value)` of a value that may be anything keeps them all, so most larger programs gain. Do not use the
flag with a program that reads its functions' texts, for example to find the names of parameters.

```bash
js2wasm main.js --omit-function-source
```

### `--no-quickjs`

Leaves QuickJS out: an `eval` or `Function` whose text is known only at run time then throws an `EvalError`. From
JavaScript: `{ runtimeEvalProvider: false }`.

js2 compiles code. A text that it can work out while it compiles (`eval("a + 1")`, `new Function("return this")`) is
compiled like the rest of the program. Only for a text that nobody can know before the program runs (`eval(userInput)`)
does js2 put [QuickJS](https://github.com/quickjs-ng/quickjs) into the module, with a warning. A program without such a
call never contains it. This works with every target, `--native` included. [What such code can do, and what it
costs](run-time-code.md).

### `--js-string-builtins`

On `standalone` and `linear`, use JavaScript strings at the JS host boundary.
This option is off by default. It requires a JS engine with `wasm:js-string`
and WasmGC arrays, including for the linear adapter. Leave it off for native
and WASI hosts. The default linear target still needs no GC arrays.

```js
const result = await compile(source, { target: "linear", jsStringBuiltins: true });
const host = buildCompiledImports(result);
const { instance } = await instantiateWasm(result.binary, host.env);
host.setInstance(instance);
const api = wrapCompiledExports(result, instance);
```

For fixed, required scalar signatures such as `join(a: string, b: string): string`,
the Wasm export accepts and returns strings as `externref`. Use the wrapper for
dynamic values, default arguments, nested strings and exception handling. Page
calls and callbacks use `env.__page_text` for string payloads alongside the
numeric protocol for headers and handles. The host still controls page access.

`instantiateWasm` enables the engine builtins. With your own loader, pass
`{ builtins: ["js-string"] }` to WebAssembly compilation or instantiation.
The engine copies UTF-16 code units at the boundary. Internal string layouts
stay unchanged. The linear adapter uses a temporary packed array and retains
at most 128 KiB of array data per instance for reuse. Larger arrays are temporary.

### Direct calls from the JavaScript API

Use `jsHost: true` on either backend when JavaScript will instantiate the module.
The playground enables it for single scripts. A direct console import prints
synchronously. Give `buildCompiledImports` a `print` callback to receive the
output instead of using the host console. For programs that use the general
bridge, give the same callback to `wrapCompiledExports`.

```js
const result = await compile('document.body.textContent = "Hallo"; console.log(7);', {
  target: "linear",
  jsHost: true,
  deferTopLevelInit: true,
});
const options = { domRoot: document.querySelector("#app"), print: (line) => console.log(line) };
const imports = buildCompiledImports(result, undefined, options);
const { instance } = await WebAssembly.instantiate(result.binary, imports);
imports.setInstance(instance);
wrapCompiledExports(result, instance, options).__module_init();
```

The compiler checks the whole script or a single exported procedure with no arguments.
It handles numeric expressions, string literals, element creation and lookup,
`appendChild`, text reads and writes, and direct throws of standard errors with
literal messages. DOM references are scoped to the supplied mount. Leave the
option off for page request observers. Reassigned methods, handlers and other
dynamic uses keep the general bridge. Native and WASI builds ignore this option.

### `--direct-intl`

On JS hosts, `directIntl: true` enables direct constructor and method imports for
`Intl.NumberFormat`, `Intl.DateTimeFormat` and `Intl.Collator`. Each declaration
creates its own formatter in the host realm. A private Wasm `externref` global
keeps it alive for repeated calls in that instance. The JS runtime supplies the
imports through `buildCompiledImports`. Use `instantiateWasm` and
`wrapCompiledExports` as above. The option enables the JS string adapter on
specialized modules and needs the same engine support on both targets.

```ts
const amount = new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" });
export function price(value: number): string {
  return amount.format(value);
}
```

The compiler specializes private top-level `const` declarations in single-file
programs with literal locales and options. Calls must be `format(number)` or
`compare(string, string)`. A receiver that escapes, a dynamic configuration,
a different Intl method, or an unsupported use leaves the internal library in
place. The optimization also skips programs with exception handlers, source
maps, restricted clocks or hardened built-ins. Assume stable standard host
methods. Locale data, defaults, time zones and errors come from the host.
WASI and native builds ignore the option.

### `--hide-time`

For code you do not trust, with every target: the program cannot measure how long its own code runs.
From JavaScript: `compile(source, { hideTime: true })`. This makes attacks such as Spectre harder. It does not prevent
them, so keep secrets in another process. [What it does and what it does not](untrusted-code.md).

### `--evaluate-start`

Runs all top-level code while compiling and puts what it leaves behind into the module, as a snapshot does. js2 does that
anyway for code that takes a few seconds at most and leaves up to 1 MB. The option lifts both limits: use it for a
program that prepares large tables, or reads files it always needs, before its first answer. TypeScript's compiler with
its library files read ahead gives its first answer after 0.5 s instead of 0.6 s on WasmGC. From JavaScript: `compile(source, { evaluateStart:
true })`.

```js
const library = parse(LIBRARY_TEXT); // runs once, while compiling
export function check(text) {
  return compare(parse(text), library);
}
```

Code that asks the host for something, throws or takes many minutes stays, and a warning says so.

A program with `--native` can ask for files and arguments at any time. Of it, the modules run while compiling that come
before the first one that asks: put the preparation in a module of its own and import it first, before `node:` modules. A WASI command on WasmGC
keeps all of its start.

### `--native`

Writes a program for the machine you are on, `<name>` without an extension (`<name>.exe` on Windows), in place of the WebAssembly files:

```bash
js2 app.js
./app
```

It compiles for linear memory and gives LLVM's text form of the result to clang. Building needs clang 15
or newer; set `CC` for a certain one. The program needs
nothing: arguments, environment, standard input, files and timers work as in a WASI command
([list](standalone-io.md#process-and-nodefs)), but with the files that you may open yourself, not only granted
directories.

For a development build, use `--native -O0` or `--native --prefer quick-build`. Both skip Binaryen and
use clang `-O0` for the program and runtime. For a production build, `--native --prefer fast -O4` uses
Binaryen at level 4 and clang at the normal native level of `-O3`.

With `--cache-dir`, js2 can reuse each native object compiled from unchanged LLVM text with the same clang,
optimization level and processor settings. The C runtime is rebuilt against the current system headers and the executable
is linked again.

- Linux, macOS and Windows. It is tested on Linux and Windows with an x86-64 processor and on macOS with an ARM one.

  | System | clang |
  | --- | --- |
  | Linux | `apt install clang` or the package of your distribution |
  | macOS | `xcode-select --install` |
  | Windows | `winget install LLVM.LLVM`, and the C++ tools of [Visual Studio](https://visualstudio.microsoft.com/visual-cpp-build-tools/) |

- On Windows the program is `<name>.exe`, and it can be neither a server on a socket that it is started with nor use WebGPU. The names in
  `process.env` have to be spelled as in the system there, so `Path`, and timers wait while a line is typed.
- The program uses all instructions of the processor it is built on, among them wide vectors (AVX2, AVX-512), which clang
  uses for loops over typed arrays. For other machines name the oldest processor it has to run on:
  `--native-cpu x86-64-v2` fits every x86-64 one from about 2009 on. On a processor that lacks an instruction the program
  stops with an error that says so.
- `--native-webgpu <dir>` gives it [WebGPU for calculations](#--native-webgpu-dir).
- What js2 lacks is missing here too, such as other modules of Node. Import packages as one file, made with a
  bundler.
- An endless recursion stops the program with `call stack exhausted` and exit code 134, instead of a `RangeError` that
  `catch` sees. Output that was not written yet is lost.
- It cannot be combined with `--target`, `--standalone`, `--wat`, `--emit-wat`, `--component`, `--wit` or `--host-bridge`.
- A program that prints objects has about 1.7 MB and takes about a minute to build.

### Profile-guided native builds

Use a representative input to tell LLVM which functions and branches run often.
Use the same clang, source and build settings for both builds. You need clang's
profiling runtime and a matching `llvm-profdata`. The following example uses a program
that reads from standard input on macOS or Linux.

```bash
js2wasm app.js --native --native-profile-generate
LLVM_PROFILE_FILE=app.profraw ./app < training.txt
llvm-profdata merge app.profraw -o app.profdata
js2wasm app.js --native --native-profile-use app.profdata
./app < test.txt
```

`--train` does all of this in one step. Only running the first executable collects counters. SIGTERM and SIGINT end it with
status 0 after it has written them. The second build replaces
it. Recreate the profile when the program or toolchain changes. Compare the
result on a separate input against the ordinary optimized build. LLVM can
discard counters when the control flow changes. The CLI forwards clang's
warnings during profile use even if the build succeeds. Code size
and build time can increase. Both modes skip the native object cache and
require optimization. Leave off `-O0` and `--prefer quick-build`.

For a command split into regular LLVM code files (`code-1.ll` and peers),
`--native-profile-use` lets Apple clang and its linker optimize frequent calls
between those files with ThinLTO. This can increase the executable size.
It requires the plain Apple driver on an Apple target. Oversized modules
with separate compilation units, process workers, counter collection and
automatic training with `--train` keep their usual link settings.

### `--train <file>`

Runs the program on sample data while it is compiled, and orders its code by what runs often. V8 does the same for
JavaScript while it runs. A Wasm engine cannot, so this option helps programs that spend their time in many places:
TypeScript's scanner, parser and binder become 13 % faster.

`<file>` is a JavaScript module. Its default export gets the program's exports, which take and return plain JavaScript
values, and calls them the way real use does:

```js
// train.mjs
import { readFileSync } from "node:fs";
const text = readFileSync(new URL("./sample.txt", import.meta.url), "utf8");
export default ({ parse }) => parse(text);
```

```bash
js2wasm parser.ts --target standalone --train train.mjs
```

- The program does the same as without it, also for data that the sample does not show. Only the place of the code changes.
- The function runs 8 to 16 times, each time with a new instance or a second time with the same one. It has to end before it returns.
- With a source map, which describes the places in the code, only the hints about branches are added.
- For standalone and linear modules without imports, and for native programs (below).
- If the run fails, js2 says why and writes the module without it.

In the API, `train` of `compile()` gets the instance's exports and the compile result:
`train: (exports, result) => wrapCompiledExports(result, exports).parse(text)`.

#### Native programs

With `--native` the default export gets the path of the program with counters. It starts the program, uses it, and waits
until it has ended. Then clang optimizes the program by what has run. That needs clang's profiling runtime and a matching
`llvm-profdata`.

```bash
js2wasm server.cjs --native --train train.mjs
```

- SIGTERM and SIGINT end a program with counters, which writes them first. So a script can train a server:
  [`examples/http-server/train.mjs`](../examples/http-server/train.mjs). On Windows only programs that end by themselves
  can be trained.
- On Linux, install LLVM's linker of the same release as clang (on Debian and Ubuntu: `apt install lld`). Then small
  functions also go into other parts of a large program: the TypeScript compiler ran 4 to 7 % faster. Without it the
  program is built all the same.
- If the script fails, or no process writes counters, js2 says why and writes no program.
- Programs with workers cannot be trained.

### `--native-webgpu <dir>`

Gives a native program the standard `navigator.gpu`, so that it calculates on the graphics processor:

```bash
js2wasm app.js --native-webgpu ./wgpu-native
```

`<dir>` is an unpacked [release of wgpu-native](https://github.com/gfx-rs/wgpu-native/releases) (tested with version 29) for
the machine you are on, with `include` and `lib`. The program loads its library (`libwgpu_native.so` or `.dylib`) from the folder that it is in
itself, or from `<dir>`: ship the two files together.

- It has buffers, shaders in WGSL, bind groups, compute pipelines and passes, the queue, features, limits and error
  scopes. The parts for drawing are missing: textures, samplers, render pipelines and queries throw an error that says so.
- Nothing moves to the graphics processor by itself. WGSL has no 64 bit floating-point numbers, so results of ordinary
  JavaScript would change.
- `requestAdapter()` gives `null` where the machine has no graphics processor that the library can use.
- `mapAsync()` and `onSubmittedWorkDone()` wait for the graphics processor, and timers run after them.
- Mistakes are reported as in a browser, to an error scope or to `uncapturederror`. What nobody listens for is written to
  the standard error output.
- Memory on the graphics processor is freed by `destroy()` of the buffer or the device, and by nothing else. Bind groups
  and pipelines stay until the program ends, so make them once and not in every step.
- Without the option a program that names `navigator` does not compile, and with it one that names more of `navigator`
  than `gpu`.
- Such a program takes one to three minutes to build.

### `--watch`

`js2wasm entry.js --native --watch --cache-dir .js2-cache -o out` keeps the
compiler loaded until you press Ctrl+C. Omit `--native` for WebAssembly.
This uses the same optimization settings as a single build. The cache is optional.

After a save, js2 resolves imports again and checks the contents of the
files in the project. It reuses unchanged functions when their dependencies
still match. Changes to package metadata and symlinks can change which
modules are included. Changing a number or a string can require the
compiler to optimize the program again.

It prints `watch: build complete` or `watch: build failed` on stderr. Fix the
source and save again to recover from a compilation error. Keep the entry file
in place when starting the command. Changes outside the imported files'
directories can take up to ten seconds to detect. If a directory watch fails,
js2 checks the project every half second and retries the watch after ten
seconds. Restart after changing tools
or command-line options. The output-only commands `--wat`, `explain` and
`--reach` cannot be combined with `--watch`.

### `--cache-dir <dir>`

Keeps the optimized functions of a build in `<dir>` (safe to delete; `--cache-dir=<dir>` also works), and
later builds link them instead of making them again. The output is the same.

The CLI also reuses import lists from unchanged ES modules and compilation
results from earlier builds. It reads source files and resolves imports
again on every build. Changing a file, an option or a tool can invalidate
cached results. Builds that fail leave the last successful result available.
When an optimization succeeds on retry, cache hits repeat its warning.

For optimized native builds, the CLI can reuse compiled objects across
edits and compile up to six missing objects in parallel. It links the
executable again with the current libraries. Use a cache directory you
trust because the linker reads compiled code from it.

With `-O0` or `--prefer quick-build`, a build for development, a
program that prints objects is linked to a compiled console library, one that
uses timers or the web platform's classes (`URL`, `Headers`, `Response`,
`crypto`, `structuredClone` and so on) to a compiled library of these, and one
that uses `Intl`, `Temporal` or a method with a locale
(`n.toLocaleString("de")`) to one that has these too. Such a build takes less
than half the time. The npm package brings the three libraries; in a checkout of
js2 the first build makes the one it needs, which takes one to three minutes.
The module has 2 to 5 MB, with `Intl` or `Temporal` about 11 MB, and more where
the program picks built-ins by names made at run time (`Math[name]()`).

A program that imports modules of Node (`node:util`, `node:crypto` and the like)
is linked to a fourth library, which holds them all and comes with the npm
package only. Such a build takes about ten seconds instead of one to two
minutes. The module has about 17 MB, and always asks its host for the time, a
wake-up and random numbers. A program whose first file neither imports nor exports
anything gets no such library, nor does one that uses `Intl` or `Temporal` too.

A WASI command that needs more of Node than js2's own small `node:fs` and
`node:process` is linked to a fifth library, with the modules that reach the
system too (`node:http`, `node:net` and the like). Its module has about 23 MB and
imports 33 functions of `wasi_snapshot_preview1`, also those that the program
never calls. Other commands get no library, nor do those that import `node:vm`.

`--emit-wat` compiles without a library. A program that needs more than a
library holds is compiled as without the cache, and so is, with a warning, one
that does not fit on it.

### `--host-bridge <auto|off>`

Keep `auto` to exchange data with JavaScript.
Use `instantiateBytes` from the generated `.imports.js` and call its wrapped
`exports` for strings, arrays and objects. See [the loader example](getting-started.md#pass-strings-arrays-and-objects).
`off` disables the data bridge. WASI commands use a numeric boundary.

## Host-surface flags

`--host-bridge` is documented under [Target flags](#--host-bridge-autooff).

### `--emulate <node|none>`

Emulate a host runtime's globals so they type-check without `@types/node`.
`node` adds an ambient `process` and friends; `none` turns emulation off.
Emulation is type-level only and never changes the emitted Wasm. It is
auto-enabled when the source imports a `node:` builtin (pass `--emulate none`
to stop that); otherwise it is off, and using `process` warns you to add the
flag (#2603).

## Define / mode flags

### `--define K=V`

Substitute identifier path `K` with literal value `V` before parsing.
Repeatable. The value must be a JavaScript literal — string values must include
their own quotes.

```bash
js2wasm src/main.ts \
  --define process.env.NODE_ENV='"production"' \
  --define DEBUG=false
```

Equivalent syntax: `--define=K=V`.

### `--mode <m>`

Shorthand for a common bundle of `--define`s. One of:

| Mode | Substitutions |
|------|---------------|
| `production` | `process.env.NODE_ENV="production"`, `typeof process="undefined"`, `typeof window="undefined"` |
| `development` | `process.env.NODE_ENV="development"` |

```bash
js2wasm src/main.ts --mode production -O3
```

Useful for stripping development-only branches at compile time.

## Frontend flags

### `--check-types`

Report the type errors of the TypeScript files, as `tsc` does; most of them then
fail the compile. It needs the package `typescript` in version 5.9 installed
beside js2, which nothing else does. Without the flag an annotation is a hint: a wrong one does not stop
the compile, and the program computes what its JavaScript would. Syntax errors
always fail the compile.

What JavaScript passes to an exported function, and gets from it, still follows
the annotations: `f("5")` on `export function f(n: number)` passes `5`, and a cast
such as `return text as any` in a function declared `number` gives `NaN`.

```bash
js2wasm app.ts --check-types
```

### `--skip-semantic-diagnostics`

Skip TypeScript's **semantic** checking. Syntax errors still fail the compile;
only the type-diagnostic gate is skipped, and type *queries* keep working, so
codegen is unaffected. It wins over `--check-types`. Without that flag type
errors are not reported anyway.

A single JavaScript file does not need it for a variable that holds numbers,
strings, booleans, `null` and `undefined` in turn (`var x = 1; x = "one";`), if
every read of the variable has one certain type.

This exists for compiling **plain JavaScript packages**. A real npm package run
through strict-mode type-checking reports a wall of legitimate-but-irrelevant
diagnostics that abort the compile even though codegen would have succeeded —
acorn 8.16.0, for instance, fails on 5 `Type 'null' is not assignable to type
'undefined'`-style errors under hundreds of `Property does not exist on type`
warnings (#3717). The option has always existed on the programmatic API
(`compile(src, { skipSemanticDiagnostics: true })`), and every dogfood harness
that compiles a real package sets it; this flag is the CLI's way in.

```bash
js2wasm node_modules/acorn/dist/acorn.mjs --skip-semantic-diagnostics -o dist/
```

Do not reach for it to silence diagnostics on your own TypeScript — there the
errors are usually real.

### `--ts7`

Use TypeScript 7 (the Go port) as the parser/checker frontend. Experimental;
full migration tracked in issue #1029. Equivalent to setting `JS2WASM_TS7=1` in
the environment. The compiler loads it from the `typescript7` npm alias, so
install it as `pnpm add -D typescript7@npm:typescript@^7.1` (or the npm/yarn
equivalent).

```bash
js2wasm src/main.ts --ts7
```

## Informational flags

### `--explain`, `js2wasm explain <input.ts>`

Print the compiler-owned provider/capability report for the input and write no
artifacts. The `explain` subcommand is the same thing.

The performance report follows: the functions of the program that decide at run
time what the compiler could not prove, with the line, the work, the reason and,
where one is known, a fix. The order is an estimate from the source. In a large
program it often misses where the time goes; `--cpu-profile` orders by time.

Before the functions stand the unknowns of the program: the few places that keep
the compiler from knowing something, each with all that follows from it.

```text
  99.8 %  app.js:2  JSON.parse(text)
          a JSON text can hold anything
          slows 16 places
          fix: copy the numbers you need of it with Number(…) into variables, an object literal or a new array
```

- For slow code the share is a part of the estimated cost of all slow places, and
  the most that can go: some places stay slow with known types. Shares can
  overlap.
- For unused code the share is a part of the source text. `eval`, `import()`,
  `require` and a namespace object that is used as a value can use any function,
  so js2 leaves none out.

Then comes what makes the program slow to compile: the code that takes js2 the
most work while it follows the values through the program.

```text
  40.1 %  yaml.js:158  Object.defineProperty(t,e,{get:n,enumerable:!1})
          js2 can not tell the names of the properties that this defines, so many others may run their functions
          fix: write out the names
```

- The share is a part of that work, not a time. It is the same in each run, but
  another version of js2 can divide the work differently.
- Such helpers often come from a bundler. js2 needs none of those where it
  compiles the modules themselves.
- Above a limit js2 gives up following the values, and the report says so. The
  program still works, but its objects are slower. No single place has to stand
  out then.
- A program that takes little work has no such part.

Last come waits that could run at the same time, as in
`const a = await f(id); const b = await g(id);`, with the line that does it. js2
never changes their order. It looks only at the names, so check that no call
needs an earlier one to be done.

### `--explain-json`

Print that report as stable, schema-versioned JSON. `js2wasm explain <input.ts>
--json` is equivalent. The performance report is in its field `performance`,
which has a `schemaVersion` of its own.

### `--no-performance-report`

Leave out the performance report. A regular IR module build writes it to
`<name>.performance.json` by default. This flag leaves the module unchanged.
When producing just a native executable (`--native`) or printing WAT (`--wat`),
the CLI skips collecting report data unless it needs it for `--cpu-profile`
or `explain`. A module built with `--beside-native` still gets its report.

Its field `types` counts the operations of the source that need to know a type
(calculations, comparisons, conditions, calls, reading or writing a property):

- `proven`: the compiler knows the type, nothing is checked.
- `guessed`: a check at run time leads to code for one type, beside general code
  or without it.
- `dynamic`: each run finds out what the value is. This includes every property
  that is looked up by its name.

### `--cpu-profile <file>`

Order the performance report by the time of a real run:

```bash
js2wasm app.ts --no-optimize -o out          # keeps the names of the functions
node --cpu-prof --cpu-prof-name=app.cpuprofile run.mjs   # loads out/app.wasm
js2wasm explain app.ts --cpu-profile app.cpuprofile
```

The time of a compiler helper counts for the function that called it. V8 counts
a function that it inlines for the one around it; to see each by itself, add
`--wasm-inlining-budget=0 --wasm-inlining-max-size=0` to `node`.

### `-v, --verbose`

Accepted without effect. It listed the host imports that the older compiler dropped.

### `-q, --quiet`

Suppress the post-compile "how to run" hint.

### `-V, --version`

Print the package version and exit. The short form is a capital `V`; lower-case
`-v` is `--verbose`.

### `-h, --help`

Show the usage help and exit.

## Exit codes

| Code | Meaning |
|------|---------|
| `0` | Compile succeeded. Warnings, and any error-severity diagnostics the compiler tolerated, may still print to stderr. |
| `1` | Compile failed, the emitted module failed validation, the input file could not be read, or invalid CLI options. |

Compile errors print as `path:line:column - error: message`, one per line.

**Tolerated errors.** With `--check-types`, some TypeScript type errors do not
affect code generation — e.g. TS2678 on a `switch` case that can never match.
The compiler still produces a valid module, so the CLI writes its outputs and
exits `0`, but it prints every such diagnostic in the same
`path:line:column - error:` form, followed by a one-line `note:` with their
count. Treat them as you would a `tsc` error: the program compiled, but probably
not the way you meant.

## Examples

Minimal compile:

```bash
js2 add.ts --target standalone
```

Production build, optimized:

```bash
js2 src/api.ts --target standalone -o dist/ -O3 --mode production
```

WASI command-line tool:

```bash
js2wasm tools/hello.ts --target wasi
wasmtime -W gc=y,function-references=y,tail-call=y,exceptions=y hello.wasm
```

Inspect generated WAT for a single file:

```bash
js2wasm scratch.ts --wat | head -80
```
