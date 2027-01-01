# An HTTP server on Node's own `http`

`server.cjs` is an ordinary Node server: a text, a JSON API with `GET` and
`POST`, and server-sent events. js2wasm compiles it together with the original
files of Node v24.24.0 (`lib/_http_server.js`, `lib/net.js`, streams, buffers and
timers) to one WebAssembly module, whose only imports are the clock and the timers of its host.

Try it in a browser: <https://js2.loopdive.com/demos/edge/>

| File | What it is |
| --- | --- |
| `server.cjs` | the server; `node server.cjs` runs the same file |
| `gateway.cjs` | hands connections from outside to the server, as streams (`server.emit("connection", stream)`) |
| `clock.js` | time and timers, driven by the host |
| `entry.js` | the functions that the host calls |
| `train.mjs` | uses the native server while js2 counts what runs |
| `host.mts` | the host: moves bytes between TCP and the module, and knows no HTTP |

## As a program of its own

js2 also makes a native program of `server.cjs`, without Node's `http`: it takes js2's own lean one, which has the
functions that most servers use. It gets the listening socket from the process that starts it, as file descriptor 3.

```bash
npx tsx src/cli.ts examples/http-server/server.cjs --native -o out
systemd-socket-activate -l 8080 out/server
```

`GET /products` with one core for the server, on 2026-12-31 on a cloud machine with 4 cores (#10699):

| | First answer | 64 connections | Memory |
| --- | --- | --- | --- |
| Node 24.24.0 | 30 ms | 53,900 requests/s | 73 MB |
| `server.cjs` | 8 ms | 44,400 requests/s | 23 MB |
| the same without Node's `Buffer` | 6 ms | 50,300 requests/s | 12 MB |

`--train` makes it faster still: js2 starts a program that counts what runs, `train.mjs` uses it as clients would, and
clang optimizes the server by the counts (#10733).

```bash
npx tsx src/cli.ts examples/http-server/server.cjs --native --train examples/http-server/train.mjs -o out
```

The rest of this page is about the build with Node's original files.

## Run it

It needs Node 24. The build takes about 6 minutes and 9 GB of memory.

```bash
node scripts/node/tests/fetch.mjs                  # Node's files at the pinned commit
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
machine with 4 cores, with #9478:

| | First answer | Per request | Memory | Module (gzip) |
| --- | --- | --- | --- | --- |
| Node 24.24.0 | 29 ms | 0.06 ms | 69 MB | – |
| compiled | 263 ms | 0.68 ms | 301 MB | 21.2 MB (3.5 MB) |

So the compiled server works, but takes about 11 times as long as Node for a
request and 9 times for the first answer. It is a proof that Node's own code
runs, not a faster server. Most of a request goes to looking up properties and
functions that V8 remembers between requests (#9478).

`wasm-opt` made an earlier module (30.5 MB) 20 % smaller and a request 10 % faster, and
takes another 6 minutes:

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

- The host here is a small Node program. Nothing in the module depends on that; a
  WASI host is the next step.
- No TLS, no HTTP/2, no files or connections of the real system.
