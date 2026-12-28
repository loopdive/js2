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
| `scalar` (optional) | Same C parser linked into the Node server, 8-byte WASI copies | Reuse one idle instance per isolate |
| `joined` (optional) | Same linked command with SIMD for 16-byte WASI copies | Same reuse as `scalar` |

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
above.

## Build the server and llhttp as one module

The direct builds use the same verified Node sources and [callbacks](llhttp/callbacks.c).
Each build produces a single WASI command. At the start of each request a call initializes the C
parser and returns the address of the event records. Each input chunk then
uses an ordinary Wasm function call with the address and length of the
WASI buffer. The binding reads the records in place and calls `llhttp_finish`
on completion. The worker uses the ordinary [socket adapter](socket.js)
without descriptor 5 or a second parser instance.

The command and the C library share memory zero. Node buffers still live
in GC arrays and require copies. The optional QuickJS runtime for dynamic
code has a private memory inside the same module to keep its heap separate
from the C stack and data. This requires a runtime with Wasm multi-memory.
Use workerd for this command. The Node reference runs the JS application
directly.

`scalar` uses the existing 64-bit transfers. `joined` uses Wasm SIMD
`v128.load` and `v128.store` for full 16-byte blocks and byte operations
for the tail. GC arrays expose individual elements, so packing and unpacking
still cost work. The llhttp state machine itself is unchanged.

```sh
node --stack-size=4000 --max-old-space-size=9600 --import tsx examples/workerd-node/llhttp/build.mjs --joined --scalar
node --stack-size=4000 --max-old-space-size=9600 --import tsx examples/workerd-node/llhttp/build.mjs --joined --check
npx --yes workerd@1.20261223.1 serve examples/workerd-node/joined.capnp --multithreaded
```

The optional `--multithreaded` flag distributes independent connections
across workerd threads. Each isolate can cache one idle instance. A request
keeps one parser for all of its chunks. No shared Wasm heap or synchronization
between parsers is required.

After building all variants, run the integration checks and benchmarks
from the repository root with Node 25.9. The integration checks also read
the C callback records from the command's memory through the socket adapter.

```sh
npx --yes --package=workerd@1.20261223.1 -- node tests/dogfood/workerd-node-test.mjs --original --llhttp --joined
npx --yes --package=workerd@1.20261223.1 -- node examples/workerd-node/bench.mjs --original --llhttp --joined
npx --yes --package=workerd@1.20261223.1 -- node examples/workerd-node/bench-parallel.mjs
```

Append `--json` to save the latencies or batch times in round order.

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
loopback port for each mode and round. The modes rotate across eight rounds.
Each process handles 25 warmups per case before measurement and 50 measured
requests per case. GET and both binary echo sizes are interleaved. The
first case rotates. Each cell covers 400 sequential requests. Timings
include the client, local HTTP and reading the last byte. Process startup
and checks of status, media type, exact bytes and instance reuse are outside
the timer. The `fresh` mode includes instantiation on every request.

Measured on 2026-12-28 on a shared Apple M4 with Node 25.9.0
(llhttp 9.3.1) and workerd 1.20261223.1. The compiled C parser comes
from Node 24.24.0 (llhttp 9.5.0). Values show **p50 / p95 in milliseconds**
with the header adapter and no workerd thread pool. Both POST requests
use `/echo`.

| Mode | GET / | POST 4 KiB | POST 64 KiB |
| --- | ---: | ---: | ---: |
| `node` | 0.372 / 1.050 | 0.534 / 1.650 | 0.649 / 1.688 |
| `native` | 0.913 / 2.363 | 1.186 / 2.617 | 1.877 / 4.632 |
| `fresh` | 4.640 / 8.157 | 6.973 / 12.946 | 32.683 / 65.809 |
| `persistent` | 1.662 / 5.474 | 3.961 / 9.004 | 26.121 / 61.323 |
| `original` | 3.484 / 7.434 | 4.231 / 8.117 | 9.006 / 15.424 |
| `llhttp` | 3.255 / 6.273 | 4.020 / 6.833 | 9.009 / 17.009 |
| `scalar` | 3.355 / 7.495 | 4.047 / 7.244 | 9.281 / 16.097 |
| `joined` | 3.393 / 8.532 | 4.053 / 10.236 | 9.228 / 19.733 |

Native Node had the lowest median for all three cases. Median latency
for `joined` was 9.1, 7.6 and 14.2 times that of native Node. Relative to
the two-module build the medians rose by 4.2%, 0.8% and 2.4%. The ordering
changed across rounds. For the 64 KiB echo each build won four rounds.

SIMD changed the medians by +1.1%, +0.2% and −0.6% relative to `scalar`.
It won three, four and three of the eight rounds respectively. The p95
latencies were higher here. These runs show no consistent latency gain
from either linking or SIMD. Other jobs ran on this machine. Timings
cover the entire request, including the WASI adapter, copies and
application code. They cannot establish parser-only performance.

The compact module was 1,562,740 bytes. The original Node build was
13,504,441 bytes with the JS parser. The two-module C build used a
13,320,923-byte server and an 80,565-byte parser. The combined command
was 13,419,045 bytes for `scalar` and 13,419,311 bytes for `joined`.

## Parallel HTTP throughput

[bench-parallel.mjs](bench-parallel.mjs) rotates seven configurations
through seven rounds with fresh processes. Eight independent clients
each send eight warmups and then 32 timed 4 KiB echo requests. The timer
covers each batch of 256 complete responses. The harness verifies status,
media type and the distinct payloads after each batch. Figures below use
the median requests per second across rounds.

| Mode | Default workerd | With `--multithreaded` | First calls, default / threaded |
| --- | ---: | ---: | ---: |
| `llhttp` | 98 | 1,327 | 77.3% / 0.6% |
| `scalar` | 81 | 1,220 | 78.1% / 0.5% |
| `joined` | 89 | 1,140 | 77.5% / 0.7% |

Native Node reached 12,931 requests/s. In each of seven rounds all three
workerd configurations were faster with the thread pool. For `joined`
the ratio of medians was 12.9. The last column counts timed requests
whose `x-wasm-request` was 1. With one idle slot per isolate, running
more isolates also avoids starting the server for most requests.

### Controlling for instance reuse

Add `--pool` to `bench-parallel.mjs` to compare the same SIMD binary
with one or eight idle slots per isolate. This separate run rotates five
configurations over five rounds. [pool.js](pool.js) checks out a server for
the entire request, returns it only after success, and keeps at most eight
idle servers. To try it locally, serve `examples/workerd-node/pool.capnp`.
Each extra retained instance costs memory, so the usual limit remains one.

| SIMD command | Default workerd | With `--multithreaded` | First calls, default / threaded |
| --- | ---: | ---: | ---: |
| `joined` (one idle slot) | 99 | 1,500 | 77.3% / 0.4% |
| `pool` (eight idle slots) | 947 | 1,369 | 0.0% / 0.4% |

In this control, native Node reached 12,943 requests/s. With eight slots,
the thread pool still won five of five rounds, with a 1.45× ratio of
medians. Keeping extra instances had a much larger effect on one thread.
The ranges for threaded `joined` and `pool` overlapped (1,103–1,547 and
1,035–1,469 requests/s). The measurements are specific to this workload
and local workerd.
