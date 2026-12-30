# Real-world benchmarks

Run the same JavaScript in Node, JS2 WasmGC and JS2 linear memory. Node hosts both Wasm modules. Both builds use the required Prepared IR compiler without an extra wasm-opt pass. A program that needs an unsupported operation may throw when it reaches that operation. There is no JavaScript fallback.

## Reproduce a run

Use the repository's Node and pnpm setup and run these commands from the repository root.

```sh
pnpm install --frozen-lockfile
node --test benchmarks/applications/*.test.mjs
pnpm run benchmark:apps --only hono-routing,react-ssr --verify
pnpm run benchmark:apps --suite p0 --seed 42
pnpm run benchmark:apps --output .tmp/app-benchmarks
```

The default includes all seven cases. P0 omits React SSR. The four Acorn, Hono, React and React DOM tarballs are repository fixtures. The two remaining packages come from the npm corpus lockfile, via HTTPS or the corresponding `.tmp/apps/<package>.tgz` file. Every archive must match its SHA-512 pin. No package install scripts run.

The **Application benchmarks** workflow can run the same checks manually. The CLI writes `applications.json` in the output directory and exits nonzero if any case fails. The workflow retains that file on failure. Run on a quiet machine for timing. Each compile or execution has a 15 minute limit.

## Cases

| Name | Checked output per pass |
| --- | --- |
| acorn | Parse Acorn's own source, loaded after instantiation. Compare program type, end offset and the type and span of every top-level statement. This checks a summary of the tree. |
| hono-routing | 1,000 lookups in a router registered once. Check extracted IDs, a health route, misses and method mismatches. |
| json | 1,000 nested Unicode records. Parse, increment an ID and serialize. |
| stable-json | 1,000 objects serialized by fast-json-stable-stringify. Check the exact text. |
| zod | 1,000 object validations. Check normalized names or the first issue code and field. |
| api-in-memory | 10,000 calls including path and body construction, routing, JSON decoding, Zod validation and response construction. Verify each status and body. Expect 7,000 successes, 1,500 invalid names, 500 malformed JSON bodies and 1,000 route misses. This measures no network or HTTP server. |
| react-ssr | 128 React trees with three to eight items and escaped text and attributes. Compare every UTF-16 unit returned by renderToString from react-dom/server in production mode. |

The seed shuffles a fixed set of indices outside the timer. Each operation receives its index at runtime. The harness compares every output with the Node reference before collecting timings. A missing result, a changed output or a compile failure gets no speed comparison. A matched case covers the stated inputs only. See the [npm report](https://js2.loopdive.com/npm-compat.html) for broader coverage.

## Measurement boundaries

Each target gets five fresh processes in rotating order. Each process records setup from opening the module through initialization and loading input, the first call, three warmup blocks, calibration to at least 200 ms and nine timed blocks. Each timed call includes the numeric entry point and a rolling checksum of the entire result, checked on every iteration. Per-operation times are in microseconds. The website reports the median and middle three of the five process medians. Startup of the Node executable is excluded.

Idle RSS is the process RSS after setup. Peak RSS is the process high-water mark including Node and the measurement harness. Build time and Wasm size are separate fields. Compare runs with the same compiler flags, scenario, package versions, machine and host. Avoid comparing these times with the older registration or package-import probes.

## Updating the website

Run the full suite on a clean commit. Review errors, confirm a second checkout reproduces each output digest and use the same host for timing comparisons. Copy the complete validated report to `website/public/benchmarks/results/applications.json` in a reviewed change. A verification-only report shows coverage without speed claims. Keep old results in Git. For a new case add a driver under `programs/`, declare dependencies in `setup.mjs`, add a count and a test, and update the website labels. Increment the report version when measurement boundaries change.
