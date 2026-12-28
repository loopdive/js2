# A persistent Node HTTP server on Cloudflare workerd through WASI

[server.js](server.js) serves JSON, echoes binary uploads and handles conditional requests. The same file
runs under Node, under [Cloudflare's node:http](https://developers.cloudflare.com/workers/runtime-apis/nodejs/http/)
and compiled to Wasm with either compact HTTP or Node’s own modules.

| Mode | HTTP implementation | Lifetime |
| --- | --- | --- |
| `node` (reference) | Native Node outside workerd | One server per process |
| `native` | Cloudflare's `nodejs_compat` through `httpServerHandler` | One JS server per isolate |
| `fresh` | js2's compact `node:http` in `command.wasm` | New instance per request |
| `persistent` (default) | Same `command.wasm` | Reuse one idle instance |
| `original` (optional) | Node's own JavaScript HTTP and stream modules in `original.wasm` | Reuse one idle instance |
| `llhttp` (optional) | Node's HTTP modules with the original C request parser in a second Wasm module | Reuse a server and parser together |

All WASI modes explicitly turn off `nodejs_compat`. The builds share
js2's existing [WASI socket bindings](../../scripts/node-lib/runtime/wasi/bindings/net/).
[original.js](original.js) asks for Node's `Server` class. That selects
Node's `lib/http.js`, `_http_server`, `net`, `buffer` and internal modules
from the library shipped with js2. The [module selection test](../../tests/issue-10044-workerd-node-library.test.ts)
checks both paths. The original build uses js2's bindings for the native
parts of Node, including the HTTP parser.

## Run locally

From the repository root with dependencies installed and Node 25.9:

```sh
node --stack-size=4000 --max-old-space-size=6000 --import tsx src/cli.ts examples/workerd-node/command.js --target wasi --no-optimize --no-dts -o examples/workerd-node
npx --yes workerd@1.20261223.1 serve examples/workerd-node/config.capnp
```

In another terminal, the `x-wasm-request` header counts calls on that
instance. For two requests in sequence it should go from 1 to 2.

```sh
curl -i http://127.0.0.1:8787/
curl -i --data-binary 'Grüße 🌍' http://127.0.0.1:8787/echo
curl -i -H 'X-Request-Id: demo' http://127.0.0.1:8787/headers
curl -i -H 'If-None-Match: "demo-v1"' http://127.0.0.1:8787/headers
```

These commands start their own servers on temporary loopback ports:

```sh
npx --yes --package=workerd@1.20261223.1 -- node tests/dogfood/workerd-node-test.mjs
npx --yes --package=workerd@1.20261223.1 -- node examples/workerd-node/bench.mjs
```

To include the original modules, also build the larger module below, then
append `--original` to either command. Both programs also accept a path
to a local workerd executable. Node 24.4.1 needs `--experimental-wasm-exnref`
after `node` to validate the module.

```sh
node --stack-size=4000 --max-old-space-size=9600 --import tsx src/cli.ts examples/workerd-node/original.js --target wasi --no-optimize --no-dts -o examples/workerd-node
```

## Run the original C parser

From the repository root, first build `command.wasm` as above. Then run

```sh
node --stack-size=4000 --import tsx examples/workerd-node/llhttp/build.mjs --check
node --stack-size=4000 --max-old-space-size=9600 --import tsx --import ./examples/workerd-node/llhttp/binding.mjs src/cli.ts examples/workerd-node/original.js --target wasi --no-optimize --no-dts -o examples/workerd-node/llhttp
npx --yes --package=workerd@1.20261223.1 -- node tests/dogfood/workerd-node-test.mjs --llhttp
npx --yes workerd@1.20261223.1 serve examples/workerd-node/llhttp.capnp
```

[build.mjs](llhttp/build.mjs) fetches four files from the [pinned Node revision](../../scripts/node-tests/pin.json)
or reads them from a Node source directory supplied as a positional argument.
It checks SHA-256 digests and compiles llhttp 9.5.0 unchanged with js2.
The optional `--check` requires Clang and compares the events and error codes
with a native build on 16 messages. Whole messages, one-byte chunks and
every two-part split give 741 runs, including 344 invalid or incomplete inputs.

The preload changes only the HTTP message binding in this compiler process.
The [C callbacks](llhttp/callbacks.c) report URL, fields, body spans and
message boundaries to the compiled Node server. The worker passes bytes and
events through descriptor 5, private to each server instance. Both modules
import only WASI Preview 1. This bridge handles the example's strict HTTP/1.0
requests, one per connection. It lacks upgrades, keep-alive and the full set
of Node parser errors. It adds a second linear memory and copies bytes.

Pass `--llhttp` to the benchmark to include this mode. Add `--original`
to compare with the JS parser after building the separate `original.wasm`
above. To compare all six servers after building both variants, run

```sh
npx --yes --package=workerd@1.20261223.1 -- node tests/dogfood/workerd-node-test.mjs --original --llhttp
npx --yes --package=workerd@1.20261223.1 -- node examples/workerd-node/bench.mjs --original --llhttp
```

Append `--json` to the benchmark to save individual latencies in round order.

## How reuse and streaming work

1. [worker.js](worker.js) sends one HTTP/1.0 request over a virtual connection.
   For a known length the guest reads the upload as it arrives. Unknown lengths
   require buffering to compute the byte count. Both paths cap uploads at 64 KiB.
2. [socket.js](socket.js) presents a listener on descriptor 3 and a client on
   descriptor 4. WebAssembly JavaScript Promise Integration lets `fd_read`
   wait for the next chunk within the current request. `fd_write` copies
   bytes out of Wasm memory and forwards them to the response stream.
3. [command.js](command.js) closes the listener after accepting one request.
   The command returns after the connection closes. The next request calls
   `serve()` to listen again on the same server. Only the first calls
   `_start()`. No pending promise crosses the request boundary.
4. Overlapping requests get separate instances. At most one idle instance
   stays cached. A trap discards the affected instance. Application globals
   can persist, so they must never hold private data from a previous request.

[headers.js](headers.js) passes end-to-end fields between Fetch and Node.
The adapter derives the host from the URL, computes request length and lets
workerd frame the response. It removes connection-specific fields, including
those named by `Connection`, and reserves `x-wasm-request` for the counter.
Fetch can normalize casing and combine field values. Response cookies remain
separate. Each request head including the request line has a 16 KiB limit
(431). An oversized response head or transfer-coded response fails with 502.

`GET /headers` returns the supplied `X-Request-Id`, two cookies and an ETag.
It demonstrates a single exact `If-None-Match` match with a bodyless 304.
The adapter also omits the body for HEAD, 204 and 205 responses.

There is no filesystem, outbound network, upgrade or durable storage. The
adapter advances a virtual clock for short scheduler sleeps with a 100 ms
budget per request and a limit of 256 polls without read progress. Hosted
Cloudflare Workers have not been tested.

## Local HTTP latency

[bench.mjs](bench.mjs) starts one server in a separate process on a new
loopback port for each mode and round. The modes rotate across six rounds.
Each process handles 25 warmups per case before measurement and 50 measured
requests per case. GET and both binary echo sizes are interleaved. The
first case rotates. Each cell covers 300 sequential requests. Timings
include the client, local HTTP and reading the last byte. Process startup
and checks of status, media type, exact bytes and instance reuse are outside
the timer. The `fresh` mode includes instantiation on every request.

Measured on 2026-12-28 on a shared Apple M4 with Node 25.9.0 and
workerd 1.20261223.1. Values show **p50 / p95 in milliseconds** with
the header adapter. Both POST requests use `/echo`.

| Mode | GET / | POST 4 KiB | POST 64 KiB |
| --- | ---: | ---: | ---: |
| `node` | 0.382 / 1.654 | 0.551 / 1.350 | 0.668 / 1.358 |
| `native` | 0.902 / 1.952 | 1.138 / 2.224 | 1.814 / 3.788 |
| `fresh` | 4.694 / 7.743 | 6.774 / 11.285 | 32.592 / 56.543 |
| `persistent` | 1.669 / 3.746 | 3.866 / 7.133 | 27.348 / 41.080 |
| `original` | 3.693 / 8.396 | 4.368 / 8.243 | 9.868 / 16.687 |
| `llhttp` | 3.426 / 6.378 | 4.153 / 6.744 | 9.768 / 16.268 |

Native Node had the lowest median for all three cases. With a 64 KiB
upload, the persistent compact server took 2.8 times as long as llhttp.
With GET, llhttp took 2.1 times as long as the persistent compact server.
Only `fresh` and `persistent` use the same binary and isolate reuse.

The two original-module builds were close. With llhttp, median latency
was 7.2%, 4.9% and 1.0% lower in the three columns. The faster parser
varied by round. Running the previous example with the same benchmark
gave the opposite ordering (llhttp medians 3.736, 4.308 and 10.428 ms
versus 3.580, 4.211 and 10.186 ms for the JS parser). The machine ran
other jobs during both runs. These results include the WASI bridge,
memory copies and application code. They cannot establish a parser-only
speedup or predict hosted latency.

The unoptimized compact module was 1,562,763 bytes. The original Node
build was 13,504,412 bytes with the JS parser. The C variant used a
13,317,071-byte server and an 80,565-byte parser.
