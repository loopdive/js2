# Write a file from a WASI command

[hello-fs.ts](hello-fs.ts) prints `hello world` and writes the same line to
`hello.txt`. It uses ordinary `console.log` and `writeFileSync` from `node:fs`.
The compiler provides these operations over WASI Preview 1. The runtime
supplies standard output and access to a directory.

## Compile from a checkout

After [installing dependencies](../../CONTRIBUTING.md#development-setup),
run the following from the repository root.

```bash
node --import tsx src/cli.ts examples/wasi/hello-fs.ts --target wasi -O0 -o .tmp/hello-fs
cd .tmp/hello-fs
```

With a local package installation, substitute `npx js2wasm` for
`node --import tsx src/cli.ts`. The output is a WasmGC command module.
The following examples grant the command access to the output directory.
Use a scratch directory because the command overwrites `hello.txt`.

## Run with Wasmtime

```bash
wasmtime -W gc=y,function-references=y,tail-call=y,exceptions=y --dir=. hello-fs.wasm
cat hello.txt
```

The first line of output comes from the program. The second comes from the
file. Both should read `hello world`. If printing works but file creation
fails, check the `--dir` grant and the working directory.

## Run with Node.js

From the same directory, provide the WASI imports and start the command.

```bash
node --input-type=module <<'JS'
import { WASI } from "node:wasi";
import { readFile } from "node:fs/promises";
const wasi = new WASI({ version: "preview1", preopens: { ".": process.cwd() } });
const bytes = await readFile("hello-fs.wasm");
const module = await WebAssembly.compile(bytes);
const instance = await WebAssembly.instantiate(module, wasi.getImportObject());
wasi.start(instance);
JS
cat hello.txt
```

## Choosing a runtime

The runtime must support the Wasm features used by the program in addition
to WASI Preview 1. See the [runtime comparison](../../docs/running-outside-node.md)
and [supported file operations](../../docs/standalone-io.md#process-and-nodefs).
For a local executable built through LLVM and clang, see
[`--native`](../../docs/cli.md#--native). That executable runs with the
permissions of the process.
