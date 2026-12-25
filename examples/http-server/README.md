# An HTTP server on Node's own `http`

`server.cjs` is an ordinary Node server: a text, a JSON API with `GET` and
`POST`, and server-sent events. js2wasm compiles it together with the original
files of Node v24.24.0 (`lib/_http_server.js`, `lib/net.js`, streams, buffers and
timers) to one WebAssembly module without any import.

| File | What it is |
| --- | --- |
| `server.cjs` | the server; `node server.cjs` runs the same file |
| `gateway.cjs` | hands connections from outside to the server |
| `clock.js` | time and timers, driven by the host |
| `entry.js` | the functions that the host calls |
| `host.mts` | the host: moves bytes between TCP and the module, and knows no HTTP |

## Run it

It needs Node 24. The build takes about 6 minutes and 9 GB of memory.

```bash
node scripts/node-tests/fetch.mjs                  # Node's files at the pinned commit
npx tsx examples/http-server/build.mts
node examples/http-server/out/host.mjs 8080
```

```bash
$ curl -d '{"name":"Hat","cents":990}' http://127.0.0.1:8080/products
{"id":3,"name":"Hat","cents":990}
$ curl -N http://127.0.0.1:8080/events
```

## Against Node

`npx tsx examples/http-server/bench.mts` starts both, compares their answers and
measures them. On 2026-12-25, on a cloud
machine with 4 cores, compiler `1508386e`:

| | First answer | Per request | Memory | Module (gzip) |
| --- | --- | --- | --- | --- |
| Node 24.24.0 | 26 ms | 0.06 ms | 69 MB | – |
| compiled | 665 ms | 0.96 ms | 447 MB | 30.5 MB (4.5 MB) |
| compiled, with `wasm-opt -O2` | 631 ms | 0.86 ms | 442 MB | 23.9 MB (3.8 MB) |

So the compiled server works, but takes about 15 times as long as Node for a
request and 24 times for the first answer. It is a proof that Node's own code
runs, not a faster server. `wasm-opt` takes another 6 minutes:

```bash
node node_modules/binaryen/bin/wasm-opt --all-features --disable-custom-descriptors \
  --disable-compact-imports examples/http-server/out/server.wasm -O2 -o server-optimized.wasm
```

- **First answer**: from the start of the process to the answer, median of 7.
- **Per request**: `GET /products` over one kept-alive connection, one after the
  other, median over 4 seconds.
- The answers to six requests (text, JSON, `POST`, broken JSON, events, 404) are
  the same, status and headers included, except for the `Date` header.

## Limits

- The `Date` header says 1970: `new Date()` does not ask the host for the time yet.
- The host here is a small Node program. Nothing in the module depends on that; a
  WASI host is the next step.
- No TLS, no HTTP/2, no files or connections of the real system.
