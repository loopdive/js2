# npm programs against V8: measurements and tools for the handover (2027-01-01)

Not meant for `main`: a working branch that holds the tools behind the briefing on coordination PR #8775.
Programs: React, lodash, zod, marked, Prettier as bundled by js-runtimes/js-runtimes.github.io (`fork/bench`: `npm ci`, then
`node bundle.mjs OUT react lodash zod marked prettier`).

Run from the checkout, with Node 25 (`NODE25=...`):

| step | command |
| --- | --- |
| build | `node --max-old-space-size=9000 --import tsx benchmarks/npm-programs/build.mts SRC.js standalone OUT.wasm names` (React 5.5 min, 2.3 to 3.2 GB) |
| time (warm ms, several processes, files alternate) | `t.sh 7 react.js react.wasm` |
| profile of the warm half only | `node --stack-size=3000 warm.cjs OUT.cpuprofile X.wasm`, then `prof.cjs OUT.cpuprofile 40 [HELPER = its callers]`, `groups.cjs`, `hot.sh` |
| source line of each `__closure_N` | apply `print-closure-lines.patch`, compile with `DBG_NAMES=1`; `react.names` is such a list |
| text of the module | `nolocals.mjs IN OUT` (local names repeat, `wasm-as` refuses the text otherwise), `wasm-dis --all-features`, `fn.py X.wat NAME` |
| callees per call site | `calls.py X.wat Y.wat census`, `as.sh Y.wat Y.wasm`, `SKIP=300000 OUT=sites.json node --stack-size=3000 run.cjs Y.wasm`, `sites.py sites.json 30` |
| experiments on calls | `calls.py X.wat Y.wat clone`; `sigs.py CENSUS.wat sites.json sigs.json`, `calls.py X.wat Y.wat front sigs.json` |

The experiments of `calls.py` leave out the depth counter and the exception frame: for measuring only.
`warm.cjs` starts at the 4th reading of the clock. lodash reads the clock itself, so its warm half needs another mark.
