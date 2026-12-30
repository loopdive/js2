# The figures on the website's Python page

`website/python/` shows three files that are made by hand:

- `website/public/benchmarks/results/python.json`: `npx tsx scripts/python-benchmarks/build.mts`. It takes about 7 minutes,
  and nothing else may run beside it. It needs `python3.14` and, for the native programs, clang.
- `website/public/benchmarks/results/cpython-tests.json`: CPython's own tests in WebAssembly, and the list of all their cases
  from a regular Python that was built from the same source:

  ```sh
  pnpm -s run test:cpython "$lib" --all --target wasm --timeout-ms 300000 > .tmp/cpython.jsonl
  ./python -m test -u all --list-cases > .tmp/cases.txt
  node scripts/cpython-results.mjs .tmp/cases.txt .tmp/cpython.jsonl
  ```

- `website/public/benchmarks/results/cpython-history.json`: the pass rate over time. The last command above adds the new
  results to it. For an earlier version, run the first command in a checkout of that commit, and then
  `node scripts/cpython-results.mjs --commit <sha> .tmp/cases.txt <its report>`. The suite runs since `4b8c3a414`
  (2026-12-28).
