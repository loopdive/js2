# Deno loader: transparent js2wasm compile-on-import (#642)

Import a plain TypeScript module **as WebAssembly** from Deno. The loader
reads the module's source, compiles it with js2wasm to a WasmGC module,
instantiates it, and hands back directly callable exports:

```ts
import { loadWasmModule } from "./js2wasm-loader.ts";

const mod = await loadWasmModule(new URL("./modules/greet.ts", import.meta.url));
mod.greet("Deno"); // "Hello, Deno!" — computed inside the Wasm module
```

[`modules/greet.ts`](./modules/greet.ts) is ordinary TypeScript — nothing in it
is Wasm-specific. The loader passes the original source and filename to the
compiler. Type annotations describe the exported parameters and return values.

## Run it

This historical example uses [the locked @loopdive/js2 0.70.0](deno.lock).
It exercises that release's loader and requires Deno 2 with npm support.
Run it from this directory.

```bash
deno task start
# or: deno run --allow-read --allow-env main.ts
```

Expected output:

```
Hello, Deno!
add(2, 3) = 5
fib(10)   = 55
```

`--allow-read` lets the loader read the module source; `--allow-env` is for the
compiler's environment probes. The `@loopdive/js2` imports resolve through this
directory's [`deno.json`](./deno.json) import map to `npm:@loopdive/js2`.

## How it works

1. `loadWasmModule(specifier)` reads the source (`Deno.readTextFile`, or
   `node:fs/promises` when the same file runs under Node).
2. `compile(source)` from `@loopdive/js2` produces the Wasm binary plus a
   ready-to-pass `importObject` (#1667).
3. `WebAssembly.instantiate(binary, importObject)` + `wrapExports(instance)`
   from `@loopdive/js2/runtime` yield plain-JS-callable exports (strings,
   numbers, and marshalled struct/array returns).
4. Results are cached per specifier; repeat imports reuse the instance.

To test a source checkout, provide `compiler` and `runtime` through the
[loader options](js2wasm-loader.ts). This also lets a Node.js test use the
same loader without resolving a published package.

## Ahead-of-time alternative

To exercise the current source, run this from the repository root after
`pnpm install`.

```bash
node --import tsx src/cli.ts examples/deno-loader/modules/greet.ts --target standalone -o .tmp/deno
```

Use the [generated loader](../../docs/getting-started.md#pass-strings-arrays-and-objects)
with a matching runtime for strings. See [the WASI example](../wasi/README.md)
for a command with filesystem access and
[`../native-messaging/`](../native-messaging/) for Deno source (`Deno.stdin` /
`Deno.stdout`) compiled to pure WASI.
