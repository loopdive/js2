# The figures on the website's Python page

`website/python/` shows three files.

Made by hand:

- `website/public/benchmarks/results/python.json`: `npx tsx scripts/python-benchmarks/build.mts`. It takes about 7 minutes,
  and nothing else may run beside it. It needs `python3.14` and, for the native programs, clang.

Made every day by `.github/workflows/cpython-tests.yml` ("CPython tests"), which runs CPython's own tests in WebAssembly on
main:

- `cpython-tests.json` in the same folder: the results of the newest run
- `cpython-history.json`: the pass rate over time, one point for each measured commit

The run keeps both as an artifact. The website's build and the next daily run take them from there
(`scripts/cpython-site-results.mjs`), so the committed copies stay as they are and only count while no artifact is left:
GitHub deletes them after 90 days.

By hand, with `$lib` as in `tests/dogfood/cpython/README.md`:

```sh
pnpm -s run test:cpython "$lib" --all --target wasm --timeout-ms 300000 > .tmp/cpython.jsonl
node scripts/cpython-results.mjs .tmp/cpython.jsonl
```

- For an earlier version, run the first command in a checkout of that commit and give the second one `--commit <sha>`. The
  suite runs since `4b8c3a414` (2026-12-28).
- For a new version of CPython, build that version from source, list its cases with
  `./python -m test -u all --list-cases > .tmp/cases.txt`, and give the second command `--cases .tmp/cases.txt`. That
  updates `scripts/cpython-case-counts.json`.
