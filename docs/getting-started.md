# Getting Started

`js2` (`@loopdive/js2`) is an ahead-of-time compiler that turns TypeScript and
JavaScript into WebAssembly. There is no bundled interpreter and no engine
embedded in the output module: the compiler emits WasmGC directly. This guide
installs the CLI, compiles a first module, runs it in Node.js and the browser,
and then compiles a complete program for WASI.

The [FAQ](faq.md) explains why `js2` compiles ahead of time rather than bundling
a runtime.

## 1. Install

Use Node.js with WebAssembly GC and `try_table` exception handling. Node.js
25.9.0 works for these examples. An error mentioning opcode `0x1f` during
validation can mean the Node.js version running the compiler lacks that
feature. Check the runtime running the output too.

```bash
npm install -g @loopdive/js2
js2wasm --version
```

The npm package `@loopdive/js2` provides two commands. This guide uses `js2wasm`
to build WebAssembly. In this checkout, `js2` builds a [native executable](cli.md#--native)
by default and requires clang 15 or newer. If the
compiler cannot find the optional optimizer, it can still emit a module.
See [optimization flags](cli.md#optimization-flags) for installation choices.

This guide needs release 0.73.0 or newer.
Check the installed command with `js2wasm --help` before using newer flags.

## 2. Compile your first module

Save this as `add.ts`:

```ts
export function add(a: number, b: number): number {
  return a + b;
}
```

Compile it:

```bash
js2wasm add.ts --target standalone
```

`standalone` selects WasmGC without WASI. This example has no imports.
Programs using clocks or timers can ask the embedder for services.

The compiler writes files in the current directory. Use `-o dist` for a
separate output directory.

| File | Purpose |
|------|---------|
| `add.wasm` | The compiled WebAssembly binary |
| `add.d.ts` | TypeScript declarations for the module's exports |
| `add.imports.js` | A loader for strings, arrays and objects |
| `add.performance.json` | Static analysis of operations and types when the compiler emits a performance report |

## 3. Run it in Node.js

Save this as `run.mjs`:

```js
import { readFile } from "node:fs/promises";

const { instance } = await WebAssembly.instantiate(await readFile("./add.wasm"), {});

console.log(instance.exports.add(2, 3)); // 5
```

```bash
node run.mjs
```

## 4. Run it in the browser

The same file works in a page served over HTTP:

```html
<script type="module">
  const { instance } = await WebAssembly.instantiateStreaming(fetch("./add.wasm"), {});

  console.log(instance.exports.add(2, 3)); // 5
</script>
```

Serve `add.wasm` with the `application/wasm` media type for streaming compilation.

## 5. Compile a complete program

Save this as `hello.ts`:

```ts
const names: string[] = ["Ada", "Grace"];

for (const name of names) {
  console.log("Hello, " + name);
}
```

With `--target wasi` the program prints through WASI, the system interface that
WebAssembly runtimes such as Wasmtime provide:

```bash
js2wasm hello.ts --target wasi
wasmtime -W gc=y,function-references=y,tail-call=y,exceptions=y hello.wasm
```

Without Wasmtime, Node.js can run it too. Save this as `hello.mjs` and run
`node hello.mjs`:

```js
import { readFile } from "node:fs/promises";
import { WASI } from "node:wasi";

const wasi = new WASI({ version: "preview1" });
const module = await WebAssembly.compile(await readFile("./hello.wasm"));
wasi.start(await WebAssembly.instantiate(module, wasi.getImportObject()));
```

[Standalone I/O](standalone-io.md) shows how a program reads its input.

## 6. Compile from your own code

```js
import { compile } from "@loopdive/js2";

const source = "export function add(a, b) { return a + b; }";
const result = await compile(source, { fileName: "add.js", target: "standalone" });

if (!result.success) throw new Error(result.errors[0].message);

const { instance } = await WebAssembly.instantiate(result.binary, {});
console.log(instance.exports.add(2, 3)); // 5
```

Install the package in your project for this: `npm install @loopdive/js2`.

### Pass strings, arrays and objects

The generated loader imports `@loopdive/js2/runtime`. Use matching versions
of the CLI and the local package. For example, install
`npm install @loopdive/js2@0.73.0` and use `npx js2wasm` in that project.
The 0.71 loader lacks this form of wrapped exports.
The loader is an ES module: set `"type": "module"` in the project's `package.json`
(`npm pkg set type=module`), because `npm init` may have written `commonjs` there.

Save this as `greet.ts`, run `npx js2wasm greet.ts --target standalone`
and run the JavaScript below in Node.js as an ES module.

```ts
export function greet(names: string[]): { text: string; count: number } {
  return { text: "Hello, " + names.join(" and "), count: names.length };
}
```

```js
import { readFile } from "node:fs/promises";
import { instantiateBytes } from "./greet.imports.js";

const { exports } = await instantiateBytes(await readFile("./greet.wasm"));

console.log(exports.greet(["Ada", "Grace"])); // { text: 'Hello, Ada and Grace', count: 2 }
```

The loader copies values across the boundary. Mutations stay local to each side.
Functions cannot cross this way.

## 7. Common CLI flags

This table is for release 0.73.0.

| Flag | What it does |
|------|--------------|
| `-o, --out <dir>` | Output directory. Defaults to the current directory. |
| `--target standalone` | WebAssembly GC without WASI. |
| `--target wasi` | A program for WASI runtimes such as Wasmtime. |
| `--target linear` | Linear memory instead of WebAssembly GC. |
| `-O1` .. `-O4` | Optimizer level. The default is `-O3`. See step 1 for optimizer setup. |
| `--no-optimize` | Skip the optimizer. |
| `--wat` | Print the module as text and write no files. |
| `--component` | Build a [WebAssembly component](cli.md#--component) as a standalone library or a WASI command (default 0.2). |
| [`--wasi-version`](cli.md#--wasi-version) | Select `0.1`, `0.2`, `0.3` or `latest` with `--target wasi`. |
| `--wit` | Write the WIT interface alongside the standalone module or component. |
| `--emit-wat` | Also write the module as text, `add.wat`. |
| `--mode production` | Set `process.env.NODE_ENV` to `"production"` at compile time. |
| `--define K=V` | Replace an identifier with a literal before compiling. |

The [CLI reference](cli.md) has all of them.

## 8. Where to next

- The [playground](https://js2.loopdive.com/playground/) compiles in the browser
  and has examples to start from.
- The [compatibility reports](https://js2.loopdive.com/#goals) show which
  language features and npm packages work today.
- [Tour the compiler](compiler.md) and check one example on both backends.
- The [FAQ](faq.md) covers TypeScript types and dynamic code.
- [Status](../STATUS.md#test262-conformance) explains the Test262 results.
