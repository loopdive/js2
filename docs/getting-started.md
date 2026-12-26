# Getting Started

`js2` (`@loopdive/js2`) is an ahead-of-time compiler that turns TypeScript and
JavaScript into WebAssembly. There is no bundled interpreter and no engine
embedded in the output module: the compiler emits WasmGC directly. This guide
installs the CLI, compiles a first module, runs it in Node.js and the browser,
and then compiles a complete program for WASI.

The [FAQ](faq.md) explains why `js2` compiles ahead of time rather than bundling
a runtime.

## 1. Install

You need Node.js 22 or newer to follow this guide.

```bash
npm install -g @loopdive/js2
js2wasm --version
```

`js2wasm` is the command; `@loopdive/js2` is the npm package. On Node.js
older than 24.14 and on Macs with an Intel processor, npm leaves out the
[native optimizer](cli.md#optimization-flags). There, also run
`npm install -g binaryen`: it shrinks the module in the next step from more than
10 kB to 41 bytes.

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

`standalone` means pure WebAssembly that imports nothing from a JavaScript host.
It is the default after version 0.71.0; naming it works in every version.

The compiler writes these files to the current directory, or to an existing
directory that you name with `-o`:

| File | Purpose |
|------|---------|
| `add.wasm` | The compiled WebAssembly binary |
| `add.d.ts` | TypeScript declarations for the module's exports |
| `add.imports.js` | A loader that also carries strings, arrays and objects; not needed for numbers |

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

This needs a browser with WebAssembly GC, which current versions of Chrome,
Firefox and Safari have.

**What you can pass between JavaScript and the module:** a plain call to
`instance.exports` carries numbers, and a boolean comes back as `0` or `1`. For
strings, arrays and objects, load the module with the generated
`.imports.js` file. Save this as `greet.ts` and compile it:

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

The loader needs `@loopdive/js2` installed in the project
(`npm install @loopdive/js2`). Values are copied, so a change on one side does
not show on the other, and functions can't be passed. The loader also shows on the
console what the program prints with `console.log`. This is new after version 0.71.0.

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

## 7. Common CLI flags

| Flag | What it does |
|------|--------------|
| `-o, --out <dir>` | Output directory. It must exist; the default is the current directory. |
| `--target standalone` | Pure WebAssembly GC with no imports from JavaScript. |
| `--target wasi` | A program for WASI runtimes such as Wasmtime. |
| `--target linear` | Linear memory instead of WebAssembly GC. |
| `-O1` .. `-O4` | Optimizer level. The default is `-O3`. See the note on `binaryen` in step 1. |
| `--no-optimize` | Skip the optimizer. |
| `--wat` | Print the module as text and write no files. |
| `--emit-wat` | Also write the module as text, `add.wat`. |
| `--wit` | Also write a WIT interface file for the Component Model. Needs `--no-ir` for now. |
| `--mode production` | Set `process.env.NODE_ENV` to `"production"` at compile time. |
| `--define K=V` | Replace an identifier with a literal before compiling. |

The [CLI reference](cli.md) has all of them.

## 8. Where to next

- The [playground](https://js2.loopdive.com/playground/) compiles in the browser
  and has examples to start from.
- The [compatibility reports](https://js2.loopdive.com/#goals) show which
  language features and npm packages work today.
- The [FAQ](faq.md) covers TypeScript types, dynamic code and Test262.
