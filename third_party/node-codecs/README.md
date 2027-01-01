# Node compression libraries

The compiler ships Brotli and Zstandard as a gzip-compressed core Wasm module
in [node-codecs.ts](../../src/stdlib/generated/node-codecs.ts). The sources
are Node's unmodified [deps/brotli](https://github.com/nodejs/node/tree/5ce7963b998f5e944b6f18def1dbe23e7e2e164d/deps/brotli)
and [deps/zstd](https://github.com/nodejs/node/tree/5ce7963b998f5e944b6f18def1dbe23e7e2e164d/deps/zstd)
from the [test pin](../../scripts/node-tests/pin.json). See
[Brotli.LICENSE](Brotli.LICENSE) and [Zstd.LICENSE](Zstd.LICENSE).

## Rebuild

Use Node 24.24.0, Git and WASI SDK 29.0. The test checkout is sparse.
Git may fetch the additional objects when archiving the two directories.

```sh
node scripts/node-tests/fetch.mjs
WASI_SDK_PATH=/path/to/wasi-sdk bash scripts/node-lib/codecs/build.sh .tmp/node-codecs
node --import tsx scripts/build-node-library.mts
pnpm exec vitest run tests/issue-10995-node-codecs.test.ts
```

[codecs.c](../../scripts/node-lib/codecs/codecs.c) uses the libraries'
streaming interfaces. The JS binding sends and receives little-endian words
through a two-number function. Only the C module owns the dictionary storage,
codec handles and scratch buffers. The call is synchronous, including when
Node schedules it on a later turn. Multiple open streams share scratch space
and keep separate compression state. Closing the last one releases the buffers.

The compiler relocates the functions, globals, table and segments together.
No host compression API or JavaScript callback is part of the Wasm module.
