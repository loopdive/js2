# A compiled request handler in a Cloudflare Worker

`handler.ts` is compiled to WebAssembly. `worker.js` starts one instance for
each request, hands it the request as JSON on stdin and turns the JSON on stdout
into the response. Nothing in `handler.ts` is specific to Cloudflare.

## Run it locally

No Cloudflare account is needed: `workerd` is the open source runtime of Workers.

```bash
cd examples/cloudflare-worker
npx js2wasm handler.ts --no-ir --target wasi --no-wat --no-dts
npx workerd serve config.capnp
```

```bash
$ curl -d '{"lines":[{"id":"a","qty":3},{"id":"b","qty":1}]}' http://127.0.0.1:8787/discount
{"discounts":[{"id":"a","percent":10}]}
```

The same module runs on Wasmtime (47 or later):

```bash
echo '{"method":"GET","path":"/x","body":""}' | wasmtime handler.wasm
```

`wrangler.toml` holds the settings for `wrangler dev` and `wrangler deploy`.
Those two have not been tried.

## Limits

- The handler runs to the end before the response starts: no streaming, and no
  `fetch` from inside the module.
- `worker.js` provides reading stdin, writing stdout and stderr, and exit. A
  handler that uses time, random numbers or timers needs more WASI functions there.
- See [Running compiled programs outside Node](../../docs/running-outside-node.md)
  for what else is missing.
