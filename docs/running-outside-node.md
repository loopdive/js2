# Running compiled programs outside Node

What a compiled program can do on engines other than Node, tried on 2026-12-24
with compiler `93444e9a1`. Everything ran on one Linux machine. Nothing was
deployed, so the public networks of Cloudflare and Fastly are not covered.

## In short

- **WasmGC output runs unchanged** on Wasmtime, in Cloudflare's runtime
  `workerd`, in Deno, in Bun 1.5 and in Fastly's local runtime. Results are the
  same as in Node, including the wrong ones.
- **Linear memory output also runs on engines without WasmGC** (tried: wazero),
  but it cannot read input or print yet.
- **The gaps are in our compiler and helper, not in the engines.** The worst
  are below, each with an issue.

## Engines

13 small programs (numbers, strings, collections, classes, exceptions, JSON,
regular expressions, generators, bytes, BigInt, dates, URL, async). "Same as
Node" compares every compiled module with the same module in Node 22.

| Engine | WasmGC output | Linear memory output | Setup |
| --- | --- | --- | --- |
| Wasmtime 52 | same as Node | same as Node | none since Wasmtime 47; older versions need the flags in the [README](../README.md) |
| workerd 2026-12-17 (Cloudflare Workers) | same as Node | same as Node | none; the module must be imported, not compiled at run time |
| Deno 2.9.10 | same as Node | same as Node | a loader that provides WASI |
| Bun 1.5.0 | same as Node | same as Node | none |
| Bun 1.4.5 | 19 of 26 optimized modules refused ([#8922](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8922-older-bun-rejects-optimized-modules)) | same as Node | build with `--no-optimize` (one module tried) |
| Viceroy 0.23 (Fastly Compute, local) | 3 command programs right | not tried | none; a command that reads stdin failed |
| wazero 1.12 (Go) | refused, no WasmGC | same as Node | tail calls and exceptions switched on in Go code |
| wasmi 2.0.6 | refused, no WasmGC | refused, exceptions are off in its command line | – |

The async program was not compared on Wasmtime, wasmi and wazero, where it needs
two calls into one instance.

How many of the 13 programs compile and give Node's answer, on any engine:

| Build | Right | Rest |
| --- | --- | --- |
| Command line, `standalone` or `wasi` (WasmGC) | 11 | BigInt above 64 bits; `URL` |
| IR path, WasmGC | 6 | parts the IR path does not cover yet |
| IR path, linear memory | 6 | the same |
| Command line, `--target linear` (older backend) | 1 | most of the language |

The IR path is the one development continues on, and the default of the command line.

## Input, output and host functions

Command programs built with `--target wasi` on the IR path, the default, on Wasmtime 52. A
program that uses something from the right column is refused with its name.

| Works | Does not work |
| --- | --- |
| `console.log` of any value, `console.error`, `process.stdout.write` | |
| `process.argv`, `process.env`, `process.exit(3)`, `process.stdin` | the other members of `process` |
| `readFileSync`, `writeFileSync` and [six more](standalone-io.md#process-and-nodefs), with `--dir` for files | the other modules of Node |
| Timers, `await`, `Promise.all` | |
| `global`, Node's name for `globalThis` | |
| `Math.random`, `Date.now`, `performance.now`, `crypto.getRandomValues`, `crypto.randomUUID` | |
| `JSON.parse`, also read through an interface | |
| `TextEncoder`, `TextDecoder`, regular expressions | `URL`, `Headers`, `fetch`, `structuredClone` |

## Cloudflare Workers

[`examples/cloudflare-worker`](../examples/cloudflare-worker/README.md) is a
working handler. The Worker passes the request to the module as text on stdin
and reads the response from stdout. Three things rule out the simpler ways:

- Text parameters of exported functions throw at the boundary ([#7419](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7419-js-string-argument-into-exported-string-parameter)).
- The generated `<name>.imports.js` helper brings the whole compiler into the
  bundle (11 MB instead of about 0.1 MB) and then does not start ([#8919](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8919-runtime-helper-bundles-the-compiler)).
- Workers forbid compiling Wasm at run time, which the helper does.

The example's module is 415 kB (100 kB gzip). With the older 240 kB module of the direct path a request took a
median of 1.8 ms over local HTTP, with a new instance each time, and 7.2 ms with
a 59 kB body. Cloudflare allows [64 MiB per Worker](https://developers.cloudflare.com/workers/platform/limits/#worker-size).

[`examples/edge-workloads`](../examples/edge-workloads/README.md) measures four
typical Workers (JSON API, signed session, HTML page, redirects) against the same
source as plain JavaScript, cold and warm.

[`examples/workerd-node`](../examples/workerd-node/README.md) runs a
`node:http` server in workerd. Instead of the JSON envelope on stdin, each
request arrives on a WASI socket. The example compares status, content type
and response bytes with the same source running under Node.

## Shopify Functions

[`examples/edge-workloads`](../examples/edge-workloads/README.md#shopify-functions)
holds two functions that run in Shopify's own runner, on Shopify's current import
interface, within the size limit. Tried on 2026-12-25 with `function-runner`
9.2.4; nothing was uploaded to Shopify, so whether its production network accepts
WasmGC is not known.

## An HTTP server on Node's own `http`

[`examples/http-server`](../examples/http-server/README.md) compiles an ordinary
Node server together with Node's original modules. A small host outside moves the
bytes between TCP and the module. The answers are the same as in Node; it is much slower.

## Not tried

- WasmEdge, WAMR and Wasmer: no official package was available on the machine used.
- Spin and other hosts for components: the compiler emits no components ([#639](https://js2wasm.loopdive.com/dashboard/issue.html?slug=639-full-component-model-adapter-canonical))
  and no HTTP handler ([#640](https://js2wasm.loopdive.com/dashboard/issue.html?slug=640-wasi-http-handler-unlocks-serverless)).
- Safari.
- Whether Fastly's production network accepts WasmGC. Viceroy accepting it does
  not prove that.

## Order we suggest for the gaps

1. [#8918](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8918-wasi-build-drops-host-functions-with-a-warning): missing host functions must fail at compile time.
2. [#8919](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8919-runtime-helper-bundles-the-compiler) and [#7419](https://js2wasm.loopdive.com/dashboard/issue.html?slug=7419-js-string-argument-into-exported-string-parameter): call a module from JavaScript with text.
3. [#8920](https://js2wasm.loopdive.com/dashboard/issue.html?slug=8920-ir-path-has-no-input-or-output): input and output with linear memory.
