# js2wasm

**Direct AOT compilation from JavaScript and TypeScript to WebAssembly GC.**

This package is an unscoped proxy for [`@loopdive/js2`](https://www.npmjs.com/package/@loopdive/js2).
It exists for discoverability — installing `js2wasm` pulls in the canonical `@loopdive/js2` package.

## Install

```bash
npm install js2wasm
# or
npm install @loopdive/js2   # canonical
```

## Use

```js
import { compile } from "js2wasm";

const result = await compile(`
  export function add(a: number, b: number): number {
    return a + b;
  }
`, { target: "standalone" });
if (!result.success) throw new Error(result.errors.map(e => e.message).join("\n"));

const { instance } = await WebAssembly.instantiate(result.binary, {});
console.log(instance.exports.add(2, 3)); // 5
```

## CLI

```bash
mkdir -p out
npx js2wasm input.ts --target standalone -o out
```

This writes `out/input.wasm`. The `js2` command builds a native executable
by default and needs clang 15 or newer. For a WASI command, use `--target wasi`.
See [Getting started](https://github.com/loopdive/js2/blob/main/docs/getting-started.md)
for examples of running each output.

## Links

- Canonical package: [`@loopdive/js2`](https://www.npmjs.com/package/@loopdive/js2)
- Homepage: https://js2wasm.loopdive.com
- Source: https://github.com/loopdive/js2
- Issues: https://github.com/loopdive/js2/issues

## License

Apache-2.0 WITH LLVM-exception
