# Which lines of the compiler the benchmark programs use

Handover material of the slim-down lane (2027-01-01). Not meant for main: scratch tools, kept so that the
measurements behind the cut plan on PR #8775 can be repeated and widened. Results of the run on main `75ac40911e`
are in `results-2027-01-01/`.

## What the tools do

| Tool | What it does |
| --- | --- |
| `cov.mjs <shard> <shards> [names]` | Compiles the measured programs with one bundled compiler under V8's precise coverage. Writes one byte per bundle line and program to `.tmp/plan/b/out/prog.<name>`: 1 where the line ran during that compile. `load.<shard>` holds the lines that ran while the compiler loaded. |
| `cov-script.mjs <bundle> <out> [args]` | The same for a bundled script whose work happens at import (used for Acorn's build with a training profile). |
| `trained-merge.mjs` | Maps the coverage of that second bundle onto the first, file by file. |
| `ana.mjs areas` / `ana.mjs files <prefix> [count]` | Per area or file of `src/`: lines that ran only at load, for no program, for one, for two to four, for five or more. `TRAINED=1` includes the trained Acorn build. |
| `idle.mjs`, `idle-list.mjs list <folders>` | Whole files in which no line ran for any program, with their code lines. |
| `stub.mjs <bundle> <out> <list>` | Writes a compiler bundle in which every top-level function of the listed source files throws. |
| `bytes.mjs <bundle> [names]` | SHA-256 of the Wasm each program compiles to. Equal hashes with the stubbed bundle prove that no program uses the files. |
| `walkers.mjs <folders>` | Static count: files that walk the syntax tree or the instructions themselves, and files that import the object flow. |
| `dirs.mjs <root> <depth> [count]` | Code lines per folder by the repo's counter. |

## How to run

From the repo root, Node 25:

```bash
mkdir -p .tmp/plan/b/out && cp benchmarks/compiler-coverage/*.mjs .tmp/plan/
node_modules/.bin/esbuild scripts/compiler-bundle-entry.ts --bundle --platform=node --format=esm \
  --outfile=.tmp/plan/b/compiler.mjs --external:typescript --external:binaryen --external:typescript7 '--external:typescript7/*'
for s in 0 1 2 3; do node .tmp/plan/cov.mjs $s 4 > .tmp/plan/b/out/shard$s.log & done; wait
node .tmp/plan/ana.mjs areas
node .tmp/plan/idle-list.mjs list src/backend/wasmgc/program/ src/ir/analysis/ src/ir/classes/ src/ir/passes/
```

The programs are the eight of the merge queue's speed check, five more Octane programs, and eight bundles of
"Are We Fast Yet" when `AWFY_BUNDLES` names a folder that holds them (they are not in this repo).

To add a program (the TypeScript compiler, three.js, React, ...): add one entry to `all` in `cov.mjs` and in
`bytes.mjs` that compiles it with the bundle `M`, or bundle its build script and run it through `cov-script.mjs`.

## Limits

- Lines are lines of the bundle (types stripped). Code lines are given only for whole files.
- "Ran for no program" is not dead code: most of it is language that the programs do not use, and test262 runs it.
- 20 programs (Acorn for both backends and with a training profile). The TypeScript compiler, three.js and the npm
  programs are not in the set.
