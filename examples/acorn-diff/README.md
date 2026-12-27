# Compare Acorn syntax trees with Node.js

For the default compiler path use the [Prepared Acorn harness](../../tests/dogfood/acorn-prepared-standalone-corpus.mjs).
The examples here exercise the **older direct compiler**. They demonstrate
how to detect a difference. A successful build alone tells you nothing about
the contents of the returned tree.

## Check files from a checkout

After [installing dependencies](../../CONTRIBUTING.md#development-setup),
run this command from the repository root.

```bash
node --max-old-space-size=4096 --import tsx \
  examples/acorn-diff/acorn-diff.mjs --wasm .tmp/acorn.wasm \
  tests/dogfood/fixtures/inputs/arith.js tests/dogfood/fixtures/inputs/fn.js
```

[The driver](acorn-diff.mjs) verifies and extracts the
[pinned Acorn tarball](../../tests/dogfood/acorn-pin.json). It compiles the
same source it uses as the Node.js reference, then compares each syntax
tree. Replace the input paths with your own JavaScript files. Omit
`--wasm .tmp/acorn.wasm` to skip saving the binary.

**Known difference on [69bdfd2016d41](https://github.com/loopdive/js2/tree/69bdfd2016d41fcab90b4f64038c089b0de3fd45).**
On Node 25.9.0 with Acorn 8.16.0 the command built the module and exited
with status 1. The harness reported 27 differences for `arith.js` and 40
for `fn.js`. For example, the root node's `type` was `undefined` where the
reference returned `"Program"`. The comparison observes values after crossing
the JavaScript boundary. It does not isolate a parser bug from a conversion bug.

## Inspect one value with the generated loader

Build the local package so Node can resolve `@loopdive/js2/runtime` from
the generated loader. Keep the loader and binary together.

```bash
pnpm run build
node --max-old-space-size=4096 dist/cli.js node_modules/acorn/dist/acorn.mjs \
  --no-ir --skip-semantic-diagnostics -o .tmp/acorn-cli
```

Save the following as `.tmp/acorn-cli/run.mjs`.

```js
import { readFileSync } from "node:fs";
import { instantiateBytes } from "./acorn.imports.js";
import * as nodeAcorn from "acorn";

const { exports } = await instantiateBytes(readFileSync(new URL("./acorn.wasm", import.meta.url)));
const opts = { ecmaVersion: 2022, sourceType: "module" };
const src = readFileSync(process.argv[2], "utf-8");
console.log("compiled", exports.parse(src, opts)?.type);
console.log("native", nodeAcorn.parse(src, opts)?.type);
```

```bash
node .tmp/acorn-cli/run.mjs tests/dogfood/fixtures/inputs/arith.js
```

This printed `compiled undefined` and `native Program` on the revision
above. Use the first driver for a complete comparison. The two-step
example uses your installed Acorn for both calls. The flag
`--skip-semantic-diagnostics` skips TypeScript diagnostics on the JS input.
For an external project with a local installation of version 0.72.0,
invoke `npx js2wasm` and omit `--no-ir` since that release defaults to
the direct path.

## Reading the output

The driver groups differences from [the tree comparison](../../tests/dogfood/ast-diff.mjs).

- **QUIRK** covers an extra `sourceFile` field and certain booleans represented
  as integers. Use `--show-quirks` to include them.
- **REAL** covers other mismatches, including missing fields and wrong node kinds.

The [standalone canary harness](../../tests/dogfood/acorn-standalone-compile.mjs)
instead embeds inputs in the module. That choice avoids testing the host
bridge in the same step. The [broader corpus](../../tests/dogfood/acorn-corpus.mjs)
groups differences by feature.
