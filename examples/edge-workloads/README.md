# Edge workloads: Cloudflare Workers and Shopify Functions

Six small programs of the kind that people run at the edge, written as plain
JavaScript. Each is compiled to WebAssembly and compared with the same source as
JavaScript on the same platform. Everything runs locally; no account is needed
and nothing is deployed.

Try it in a browser: <https://js2.loopdive.com/demos/edge/>

| Program | What it does |
| --- | --- |
| `workers/api.js` | JSON API: route, filter, sort, check a posted order |
| `workers/session.js` | checks a signed token (HMAC-SHA-256 written in JavaScript) and its roles |
| `workers/page.js` | renders an HTML page with 40 products |
| `workers/redirects.js` | 1,000 redirects, cookies, A/B split |
| `shopify/volume-discount.js` | discounts lines by quantity |
| `shopify/cart-validation.js` | refuses P.O. boxes and too many bulky items |

## Result in short

Measured on 2026-12-25 on a cloud machine with 4 cores, compiler `756cc85d`.

- **Everything runs and answers as in Node**, compiled to WasmGC and to linear memory.
- **On Workers, JavaScript is faster**: compiled programs take 10 to 45 times as
  long when warm and start 6 to 47 ms later. V8 runs the source directly there.
- **On Shopify the distance is small**: the comparison is Javy, an interpreter in
  WebAssembly. Compiled to WasmGC we need about 1.6 times its instructions,
  within the size and memory limits. Compiled to linear memory, a function
  exceeds the memory limit.

## Run it

```bash
npx tsx examples/edge-workloads/build.mts                 # all, or the names of some
npx workerd serve examples/edge-workloads/out/api-standalone/config.capnp --socket-addr http=127.0.0.1:8787
curl 'http://127.0.0.1:8787/products?category=bags&sort=price'
```

`bench.mts` measures and compares every answer with that of Node:

```bash
npx tsx examples/edge-workloads/bench.mts --workerd <path> \
  --function-runner <path> --javy <path> --javy-plugin <path>
```

The tools: [`workerd`](https://www.npmjs.com/package/workerd) 1.20261223.1,
[`function-runner`](https://github.com/Shopify/function-runner) 9.2.4 and
[Javy](https://github.com/bytecodealliance/javy) 9.1.0 with the plugin that
`function-runner` brings along.

## Cloudflare Workers

| Program | Output | Size kB (gzip) | Cold ms | New instance ms | Warm µs |
| --- | --- | --- | --- | --- | --- |
| api | JavaScript | 2.4 (1.4) | 28.4 | 0.01 | 2.4 |
| | WasmGC | 312 (109) | 37.3 | 0.54 | 31.8 |
| | linear memory | 523 (161) | 38.0 | 0.38 | 35.7 |
| session | JavaScript | 2.5 (1.5) | 30.6 | 0.02 | 13.7 |
| | WasmGC | 400 (124) | 77.9 | 0.85 | 137 |
| | linear memory | 687 (192) | 59.4 | 0.75 | 152 |
| page | JavaScript | 1.2 (0.8) | 29.6 | 0.07 | 45.1 |
| | WasmGC | 222 (71) | 51.9 | 1.09 | 549 |
| | linear memory | 335 (100) | 49.4 | 1.51 | memory full |
| redirects | JavaScript | 1.7 (1.0) | 38.8 | 0.003 | 0.5 |
| | WasmGC | 421 (133) | 44.4 | 0.86 | 23.3 |
| | linear memory | 469 (142) | 45.0 | 1.29 | 25.8 |

- **Cold**: from the start of `workerd` to the first answer, median of 10 starts.
  The process itself takes most of it.
- **New instance**: one request with an instance of its own.
- **Warm**: one call of the program, the same instance for all calls.
- **Linear memory is never freed between calls**: 6 to 943 kB for each request.
  `page` fills an instance after about 120 requests, so it needs a new instance
  from time to time.

All of it is within the [limits of Workers](https://developers.cloudflare.com/workers/platform/limits/):
64 MiB for a Worker, 1 s to start, 10 ms CPU time for each request on the free plan.

## Shopify Functions

| Function | Output | Module kB | Million instructions, 10 lines | 200 lines | Largest cart |
| --- | --- | --- | --- | --- | --- |
| volume-discount | Javy | 2.4 | 1.23 | 19.8 | 109 lines |
| | WasmGC | 117 | 1.51 | 22.2 | 97 lines |
| | linear memory | 160 | 2.08 | 36.7 | 59 lines, but too much memory |
| cart-validation | Javy | 2.4 | 0.77 | 11.7 | 187 lines |
| | WasmGC | 143 | 1.08 | 13.2 | 164 lines |
| | linear memory | 195 | 1.05 | 17.8 | 116 lines, but too much memory |

- "Largest cart" is what fits in 11 million instructions. A cart of 200 lines
  exceeds that in every output, also with Javy.
- Javy's modules are small because Shopify keeps the interpreter on its side.
- Shopify's runner counts instructions; every run is a cold start. Time does not count.
- Most of our instructions copy the input into objects of the program, one call for
  each value and each piece of a name.
- The linear memory output takes 16.5 MB, because it grows its memory in steps of
  16 MB. Shopify allows 10 MiB.

[Shopify's limits](https://shopify.dev/docs/api/functions/latest): 256 kB for a
module, 10 MiB of memory, 11 million instructions for carts of up to 200 lines.
The largest function here takes 195 kB, so there is room for small functions, not
for libraries.

`shopify/adapter.wat` joins a compiled program to Shopify's import interface
(`shopify_function_v2`): it copies the input into the program, calls `run` and
copies the answer out. A program on linear memory also gets
`shopify/memory-texts.wat`, which reads and writes texts in the program's memory. Whether Shopify's production network accepts WasmGC and
exceptions has not been tried; its local runner does.
