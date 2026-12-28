# A persistent Node HTTP server on Cloudflare workerd through WASI

[server.js](server.js) serves JSON and echoes a binary upload. The same file
runs under Node, under [Cloudflare's node:http](https://developers.cloudflare.com/workers/runtime-apis/nodejs/http/)
and compiled to Wasm with either compact HTTP or Node’s own modules.

| Mode | HTTP implementation in workerd | Lifetime |
| --- | --- | --- |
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
above. The historical table below predates the C option.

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

This local example forwards only the method, request target and body, and
returns status, content type and body. It handles the demo's responses only.
There is no filesystem, outbound network, upgrade or durable storage. The
adapter advances a virtual clock for short scheduler sleeps with a 100 ms
budget per request and a limit of 256 polls without read progress. Hosted
Cloudflare Workers have not been tested.

## Local HTTP latency

One run on a busy Apple Silicon Mac, 2026-12-27, with Node 25.9.0 as the
client and workerd 1.20261223.1. The unoptimized compact module was
1,527,907 bytes and the original-module build was 8,839,699 bytes.

| Mode | GET / p50 | GET / p95 | POST /echo p50 | POST /echo p95 |
| --- | ---: | ---: | ---: | ---: |
| native | 1.567 ms | 5.622 ms | 2.068 ms | 6.256 ms |
| fresh | 6.443 ms | 78.099 ms | 9.688 ms | 89.790 ms |
| persistent | 2.420 ms | 15.655 ms | 5.894 ms | 40.499 ms |
| original | 6.206 ms | 57.707 ms | 7.441 ms | 71.387 ms |

[bench.mjs](bench.mjs) rotates the order over four rounds with a new
workerd process per mode each round. Each cell covers 200 sequential
requests (50 per round after 10 warmups). The timer covers loopback HTTP
through the last byte, including the 4 KiB echo body. After each request
the client checks the instance counter and compares status, media type
and bytes with Node. Only fresh and persistent use identical Wasm and
isolate the effect of reuse. The tails varied under load. These numbers
do not predict production latency or include workerd startup.
