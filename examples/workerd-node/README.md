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

The command and the C library share a single linear memory. Node buffers
still live in GC arrays and require copies. The example runs no dynamic
code, so the build omits QuickJS. If a program also needs the optional
QuickJS engine, the linker gives its heap a private memory inside that
same module. This case requires Wasm multi-memory.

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
from Node 24.24.0 (llhttp 9.5.0). The binaries were built at
`b1dc741b33aced`. Values show **p50 / p95 in milliseconds** with
the header adapter and no workerd thread pool. Both POST requests
use `/echo`.

| Mode | GET / | POST 4 KiB | POST 64 KiB |
| --- | ---: | ---: | ---: |
| `node` | 0.394 / 0.880 | 0.561 / 1.210 | 0.679 / 1.430 |
| `native` | 0.970 / 1.732 | 1.268 / 2.507 | 1.883 / 4.333 |
| `fresh` | 4.072 / 7.941 | 6.288 / 10.567 | 33.732 / 95.615 |
| `persistent` | 1.569 / 3.451 | 3.618 / 5.580 | 28.593 / 73.205 |
| `original` | 3.070 / 6.139 | 3.736 / 7.040 | 8.742 / 14.955 |
| `llhttp` | 3.062 / 7.402 | 3.665 / 6.871 | 8.620 / 23.037 |
| `scalar` | 2.935 / 7.746 | 3.582 / 10.150 | 8.758 / 31.414 |
| `joined` | 3.066 / 8.230 | 3.682 / 14.550 | 8.605 / 25.386 |

Native Node had the lowest median for all three cases. Median latency
for `joined` was 7.8, 6.6 and 12.7 times that of native Node. Relative to
the two-module build the medians changed by +0.1%, +0.5% and -0.2%.
The linked SIMD build had the lower median in 2, 3 and 4 of eight
rounds, respectively.

SIMD changed the medians by +4.4%, +2.8% and -1.7% relative to `scalar`.
It won 2, 3 and 4 of the eight rounds respectively. The 4 KiB p95 was
14.550 ms with SIMD versus 6.871 ms with two modules. There was no
consistent latency gain. Other jobs ran on this machine. Timings cover
the entire request, including the WASI adapter, copies and application code.
They cannot establish parser-only performance.

The compact module was 1,513,376 bytes. The original Node build was
9,514,504 bytes with the JS parser. The two-module C build used a
9,402,408-byte server and an 80,565-byte parser. The combined command
was 9,484,247 bytes for `scalar` and 9,484,513 bytes for `joined`.

## Parallel HTTP throughput

[bench-parallel.mjs](bench-parallel.mjs) rotates seven configurations
through seven rounds with fresh processes. Eight independent clients
each send eight warmups and then 32 timed 4 KiB echo requests. The timer
covers each batch of 256 complete responses. The harness verifies status,
media type and the distinct payloads after each batch. Figures below use
the median requests per second across rounds.

| Mode | Default workerd | With `--multithreaded` | First calls, default / threaded |
| --- | ---: | ---: | ---: |
| `llhttp` | 72 | 1,133 | 79.0% / 0.6% |
| `scalar` | 77 | 1,009 | 79.1% / 0.9% |
| `joined` | 70 | 1,069 | 79.3% / 0.5% |

Native Node reached 4,650 requests/s. With the thread pool, `joined` won
all seven rounds. The ratio of medians was 15.2×. The last column
counts timed requests whose `x-wasm-request` was 1. With one idle slot per
isolate, running more isolates also avoids starting the server for most
requests. Native Node ranged from 2,172 to 13,631 requests/s over seven
rounds, so absolute rates on this shared machine deserve caution.

### Controlling for instance reuse

Add `--pool` to `bench-parallel.mjs` to compare the same SIMD binary
with one or eight idle slots per isolate. This separate run rotates five
configurations over five rounds. [pool.js](pool.js) checks out a server for
the entire request, returns it only after success, and keeps at most eight
idle servers. To try it locally, serve `examples/workerd-node/pool.capnp`.
Each extra retained instance costs memory, so the usual limit remains one.

| SIMD command | Default workerd | With `--multithreaded` | First calls, default / threaded |
| --- | ---: | ---: | ---: |
| `joined` (one idle slot) | 108 | 1,263 | 77.2% / 0.6% |
| `pool` (eight idle slots) | 614 | 1,163 | 0.0% / 0.3% |

In this control, native Node reached 6,252 requests/s. With eight slots,
the thread pool won all five rounds, with a 1.89× ratio of medians.
Keeping extra instances had a larger effect on one thread. The measurements
are specific to this workload and local workerd.
