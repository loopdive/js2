# A Node HTTP server on Cloudflare workerd through WASI

[server.js](server.js) runs under Node and compiles to a WASI Preview 1 command.
It uses `node:http` to serve JSON and echo a binary upload. The Worker needs
neither a Node process nor Cloudflare's `nodejs_compat` flag. For this subset
of `node:http`, js2 selects its [compact HTTP implementation](../../scripts/node-lib/runtime/lean/http.js).

## Run locally

From the repository root with dependencies installed and Node 24:

```sh
node --experimental-wasm-exnref --stack-size=4000 --max-old-space-size=6000 --import tsx src/cli.ts examples/workerd-node/server.js --target wasi --no-optimize --no-dts -o examples/workerd-node
npx --yes workerd@1.20261223.1 serve examples/workerd-node/config.capnp
```

The compiler warns that it cannot export the server object. Only the Node
comparison uses that export. The Worker calls the command's `_start`.

In another terminal:

```sh
curl -i http://127.0.0.1:8787/
curl --data-binary 'Grüße 🌍' http://127.0.0.1:8787/echo
```

For a direct comparison, run the following after the build. The check starts
Node and workerd on temporary loopback ports and closes them afterwards.

```sh
npx --yes --package=workerd@1.20261223.1 -- node --experimental-wasm-exnref tests/dogfood/workerd-node-test.mjs
```

## How one request reaches the server

1. [worker.js](worker.js) receives a Fetch request and constructs one HTTP/1.0
   request with a fixed Host and a byte count. The version allows the server
   to finish the response by closing the connection.
2. [socket.js](socket.js) starts a fresh instance of the imported module. It
   supplies a listening socket on descriptor 3. The server discovers it through
   `fd_fdstat_get`, waits with `poll_oneoff` and accepts descriptor 4 through
   `sock_accept`. No TCP socket opens inside the module.
3. The handler reads and writes bytes through `fd_read` and `fd_write`.
   Closing descriptor 4 ends that instance. The Worker returns the status,
   content type and body.

This is a local proof of concept. It buffers requests (64 KiB maximum) and
responses, forwards no client headers, and shares no application state across
requests. The adapter advances a virtual clock for short scheduler sleeps
and stops after 100 ms of virtual time or 256 polls. There is no filesystem,
outbound networking, upgrade or streaming to the client. The adapter handles the response shapes of this
example only. Cloudflare's hosted service has not been tested.
