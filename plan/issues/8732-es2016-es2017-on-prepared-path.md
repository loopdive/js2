---
id: 8732
title: "Overview: ES2016 and ES2017 on the Prepared path"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: medium
horizon: l
feasibility: hard
task_type: planning
area: ir
goal: ir-full-coverage
sprint: current
parent: 7354
related: [8733, 8781]
---

# ES2016 and ES2017: what is open, and in which issue

An overview only: each row is work of another issue. "Passes" means the test262 file passes with `TEST262_COMPILER_PATH=ir`,
target standalone. A pull request is named where its branch has the mechanism and main does not yet.

## ES2016 (124 files)

| Measured | State | Pass |
|---|---|---|
| 2026-12-23, the files the CI run did not pass, run one by one | main 6fa09e99ad | 112 |
| the same files | main + pull requests 8542 and 8520 (b26db6692c) | 119 |
| 2026-12-23, by Session G | main 89bbfe8c + pull request 8617 | 112 |

Of Session G's other 12, six need `splice` (pull request 8520), three should come with 8542 (not run there), three are the ones named
below: `Function(…)` from text, `Proxy/has` with a proxy as target, `Iterator.prototype.chunks`. The five open after 8542 and 8520:

| File | Needs |
|---|---|
| `Array/prototype/reverse/length-exceeding-integer-limit-with-proxy` | pull request 8568; passes on its head 3da09ad5da |
| `Proxy/has/trap-is-null-target-is-proxy` | pull requests 8597 and 8546 |
| `Array/prototype/splice/create-species-length-exceeding-integer-limit` | issue 8733 |
| `Function/prototype/toString/built-in-function-object` | a `new Function` of a text known only at run time (issue 7487 leaves it out). The same harness file, `wellKnownIntrinsicObjects.js`, stops four more files of other editions |
| `Iterator/prototype/chunks/chunkSize-out-of-range` | nothing: a file of a later proposal the edition map puts here, see "Edition map" |

## ES2017 (552 files not passing in the CI run of main e5731fa4c2, 2026-12-22)

| Files | Subject | Where |
|---|---|---|
| 210 | async functions | the async lane (Session C) |
| 167 | `Atomics` without agents | pull request 8541 (its body: 163 pass) |
| 133 | `SharedArrayBuffer` | pull request 8529 (its body: 122 pass; 8 of the others with 8578, 3 are `$262.createRealm`, issue 8781) |
| 42 | `Atomics` with agents | nobody, see the next section |

## `$262.agent` and `$262.createRealm`

Both are functions of the test262 host, not of the language. Nobody has the first; for the second the harness prelude
(`scripts/test262-fyi-runtime.js`) has a stand-in that hands out the same built-ins. Counted on 2026-12-23 by the name in the text of a file, with
the edition map of main 83115f319d; how many of them fail today for this reason alone is not measured.

| Edition | `createRealm` | `agent` |
|---|---|---|
| ES5 (one self-test of the harness) | 1 | |
| ES2015 | 139 | |
| ES2017 | 5 | 42 |
| ES2018 | 5 | |
| ES2020 | 9 | 17 |
| ES2021 | 3 | |
| ES2022 | 11 | |
| ES2023 | 3 | |
| ES2024 | 13 | 53 |
| ES2025 | 2 | |
| ES2026 | 2 | |
| **ES5 to ES2026** | **193** | **112** |
| the draft (2027) / Annex B / `staging/` | 6 / 7 / 78 | |

So 100 % of ES2026 needs a second realm: `Error/isError/errors-other-realm` and `non-error-objects-other-realm`. No ES2026 file needs an agent.

- **A second agent is a second thread.** Wasm has no instruction that starts one, so the test runner must start it, from source text and with
  `eval` of its own; and a WasmGC array cannot be shared between threads, only linear memory can, so shared buffers need a second representation.
- **A second realm is a second set of the built-in objects.** Issue 8781 plans it without a host: the module holds the realm's kernel twice.

The agents are a question for the project lead: build the thread support in the test runner and the second buffer representation for these 112 files,
or count them as out of scope on standalone. Nothing of it is built or planned.

## Edition map: an open point for the project lead

`FEATURE_EDITION` in `scripts/generate-editions.ts` gives a test262 feature its edition. About 20 feature names are missing in it. A file
gets the highest edition among the names the map knows (often ES2015, from `arrow-function` or `Symbol`), and the draft edition where it knows
none. Counted on 2026-12-23 with the map of main 36388b7e14 (files with the name, per edition they land in now):

| Feature | Files |
|---|---|
| `Reflect.set` | 38 in ES2015, 7 in ES2020 |
| `iterator-chunking` | 53 in ES2015, 1 in ES2016, 24 in 2027 |
| `iterator-includes`, `Iterator.prototype.join` | 44 in 2027; 1 in ES2015 and 17 in 2027 |
| `symbols-as-weakmap-keys` | 16 in ES2015, 4 in ES2021, 8 in 2026 |
| `error-stack-accessor` | 11 in ES2015, 24 in 2027 |
| `decorators` | 24 in ES2015 |
| `class-fields-private-in` | 19 in ES2022 |
| `import-text`, `import-bytes` | 6 in ES2025, 5 in 2027 |
| `source-phase-imports-module-source` | 108 in ES2025 (a proposal) |
| `Intl.Era-monthcode`, `nonextensible-applies-to-private`, `proxy-missing-checks`, `stable-typedarray-sort`, the TypedArray names | 1 to 10 each |

The right year of each name is not checked. Changing the map moves files between editions, also into or out of the edition the merge queue
guards, so it is a decision and not part of this issue.
