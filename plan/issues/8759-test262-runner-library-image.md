---
id: 8759
title: "test262 runner: a worker compiles Temporal files on top of the precompiled library"
status: in-progress
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: m
feasibility: medium
task_type: infrastructure
area: test262
language_feature: temporal
goal: ir-full-coverage
sprint: current
related: [3451, 5353, 6723, 7551, 8373, 8374, 8635, 8710, 8718]
---

# The test262 runner uses the precompiled Temporal library

## Problem

Compiled from source, a file that uses Temporal takes about 24 s (#8373, median of 52 files, three at a time, 2026-12-23).
The runner stops a compile after 30 s, and a repeat after 10 s (`COMPILE_TIMEOUT_MS`, `RETRY_TIMEOUT_MS` in
`tests/test262-shared.ts`). CI runs four workers per machine, so most of these files would run out of time. A file runs twice,
sloppy and strict, each with its own limit.

The library compiled once (#8710) brings a program to 7.2 to 8.7 s. That number is "not validated": the modules do not run
yet. This page says what the runner needs once they do.

## Implementation Plan

### Answers in short

| Question | Answer |
|---|---|
| Who builds it | one script, `scripts/prewarm-test262-realm-library.mjs`, before the workers start. A worker never builds: that takes 27 s, near its limit |
| Where it lies | `.test262-cache/realm-library/bundle-<compiler hash>/`, one file per library, beside the two caches of this kind |
| Key | compiler bundle, library text, compile options, format version |
| How a worker loads it | once per process, at the first file that asks for it, and keeps it |
| A form the library refuses | the file fails with the refusal's name. No second try from source |
| What the shards share | one artifact from one job of the same run |
| Merge queue | nothing. It runs ES5, and no ES5 test uses Temporal |

### 1. Key

`test262CompilerBundleHash` gives the directory, as for the harness cache (#6723). The file name holds the library's name and a
digest over library text, options and format version. Builder and worker ask the same function for the path, so another
compiler is a miss and never a wrong library.

The options come from one function too. They are the worker's: `standalone`, `hostBridge: "always"`,
`exceptionKindExport`, and functions that cannot be compiled become an abort. What differs per file (Script or module, strict,
file name) is not in the key and must not change a body of the library. If it does, the compile stops with
`image holds another body of …`.

### 2. Loading

- The worker passes a supply to the compiler (#8373, point 3). It is a function the compiler calls **only if the program names
  Temporal**. So the runner has no rule about paths or features, and all other files cost nothing.
- The first call reads the file, checks key and content digest, decodes it and freezes the result. A failure is kept too.
- The heap stays at the 1,024 MB of CI. The prototype of #8374 ran within 768 MB. Local runs have 512 MB by default, so the script
  that starts them has to raise it.
- Decoding costs about 30 ms and 4 MB per worker (section 8). The limit was 2 s, so the format can stay simple.

### 3. Refused forms

| Refusal | Until |
|---|---|
| a Script's global names in the library (`propertyHelper.js`: 425 of 4,603 files) | #8718 |
| `temporalHelpers.js` (1,477 of 4,603): `super(...args)` | PR 8484 |
| `image lacks …`, `image holds another …` | each is a gap in what the library states |

**The file fails, and the row carries the refusal as its own kind.** From source it would need 24 s more in a row that has
already used 8 of its 30, and gaps would stay unseen. The report counts these rows. More than 1 % of the Temporal files: stop
and repair the library (the rule of #8635).

For a user of the compiler this is different. Nobody stops them after 30 s, so there the order is library first, then
source. The caller chooses it by what it supplies, not the compiler.

`TEST262_REALM_LIBRARIES` (#8373) gets two values: `temporal` for the image, `temporal:source` for the text. The second is for
comparisons only. The worker never changes from one to the other by itself.

### 4. CI

- A job `realm-library-image` builds the compiler bundle and the library and uploads the file for one day. It runs only when the plan's
  scope is `full`: the daily run and a run by hand. The IR shards (102) download it.
- An Actions cache across runs is useless: each day has another compiler.
- **If the job fails, the full measurement does not run.** Without the library some thousand rows would fail and look like
  regressions. The script for the old Temporal provider has the same rule.
- When `scripts/test262-current-edition.json` moves to the edition with Temporal, the queue needs the job as well. That is one
  condition, and an estimated 4 minutes per merge group.
- Load, estimated with 8 s per file and 15 s with `temporalHelpers.js` (prototype): 4,603 files, twice, are about 26 CPU hours. That is
  15 CPU minutes per shard, about 4 minutes with four workers.

### 5. What the stored format must carry

For the second pull request of #8635:

1. Key and content digest, checked when it is read.
2. **The numbers of the abort sites.** With the runner's policy a body holds the number of its abort site, counted per program
   (`AbortBodies` in `src/ir/control-flow/abort-bodies.ts`). A program has to count on from the library's last number. Otherwise
   a trap is reported at the wrong place, or a shared body differs and the file is refused.
3. The names of the library's functions with an abort body, so that a trap in the library is reported by name.
4. The exports the runner reads (`__exn_render_*`, `__stdout_*`, the vector and struct getters) belong to the program. The functions
   behind them are held by the library or marked `program`.
5. The proof that the whole program came through the Prepared path (`compilerPathVerified`) accepts functions the library
   holds. Without it no linked file counts as a pass.

**Speed of linked code.** The compiler's last steps (`finalizeInternalGcProgram`) have to run on the library before it is stored
(section 9). Since PR 8319 a file compiled from source with the runner's options skips them by accident; that is being
repaired. To be measured when the image exists: a Temporal file that computes a lot, in both forms.

### 6. Modules

| Module | Change | Lane |
|---|---|---|
| `src/ir/realm-library/`, `src/compiler/realm-library-supply.ts` | who asks for the library, and the supply | G (#8373) |
| `src/compiler/program-image.ts`, `src/wasm/image/` | write, read and link the format, with the five points above | I (#8635) |
| `scripts/test262-realm-library.mjs` (new) | path, key, options, load once. Used by the builder, the worker and `run-test262-paths.mts` | this issue |
| `scripts/prewarm-test262-realm-library.mjs` (new) | the builder | this issue |
| `scripts/test262-worker.mjs`, `tests/test262-shared.ts` | pass the supply; the row's fields `realmLibrary` and refusal kind | this issue |
| `.github/workflows/test262-sharded.yml`, `test262-runner-setup` | the job and the download | this issue |

The worker already has two functions that fetch something once, keep the answer and report a failure once (old Temporal provider,
harness provider). The third would be a copy. The common part becomes one helper that all three use.

### 7. Order

1. PRs 8570, 8643, 8644, then 8664, then #8718. At the same time the mechanism of #8373 on main.
2. The second pull request of #8635, with point 5.
3. The Temporal library on main (#8647 and the ones below it).
4. This issue: the script first, with the library's text as content until the image exists. Then the worker, then CI.

### 8. Measured: decoding

2026-12-23, 07:37 to 07:38Z, two rounds, load 13 to 15 (not a quiet machine), heap limit 1,024 MB, Node 22.23.5. Compiler: PR 8664 at
2d520a55bf. Library: the joined text of #8647, 158 KB, 47 modules. The time is reading, SHA-256, decoding and freezing, in ms.

| Format | one process alone | one with the compiler loaded | four at once, compiler loaded | memory held per worker |
|---|---|---|---|---|
| `v8.serialize` | 34 / 34 | 28 / 29 | 40 to 73 / 26 to 90 | heap +4 MB, resident +3 to 4 MB |
| JSON | 30 / 18 | 23 / 37 | 30 to 60 / 17 to 59 | heap +3 MB, resident +0 to 1 MB |

- Stored: 1,386 types, 6,163 resources (names, signatures, numbers): 1.7 MB as `v8.serialize`, 1.8 MB as JSON. Plus the function bodies as 1.1 MB of
  Wasm. The bodies as instruction trees are 9.8 MB and were not timed.
- JSON is enough. `bigint` needs a form of its own there, and `undefined` is dropped.
- Building the library: 22 s of CPU, peak 787 MB.
- Not measured: linking one file against the decoded library.

### 9. Measured: the steps after the library is stored

PR 8664 stores the library as it is emitted. A compile goes on from there, and some steps change bodies and types. Each step ran
on the library alone and on the library with a program on top. Then all 2,942 functions and 1,386 types of the library were
compared. Four programs: two lines, a binary tree, a loop of property reads, `assert.js` and `sta.js` with a small test. 2026-12-23, 07:49Z, without
`exceptionKindExport`.

| Step, in order | Changes in the library | Looks at the whole module | On the library alone |
|---|---|---|---|
| `stampAllocationOwners` | bodies and types | yes | only with its option: refuse it on a library |
| `widenNonDefaultableTypes`: non-null references become nullable | 188 functions, 646 types | no, each type by itself | same result. **Has to run before the bodies become bytes**, else Node rejects `__realm_regexp_construct` |
| `internalGcCarriers`: `externref` becomes `anyref` | 2,015 functions, 1,288 types | only for yes or no: imports, tables, exports with references, types that become equal | same result if the answer is yes |
| `liftInvocationContext`: call context as parameters | none | yes, the call graph | gives up on `__call_fn_method_0`, which also clears two globals for `new.target` (#8782) |
| `fusePropertyReads` to `specializeCursorGuards`, `passReceiverArguments` (8 steps) | none, or 11 functions | partly: most frequent keys, object layout | gives up on `js.object.get`, which begins with a TypedArray check (#8782) |
| `outlineFailureArms` | none | yes, equal arms of all functions | same result |
| `specializeNumberRegions` | 203 functions, one helper added | no | same result |
| `shareLocals` (#8757) | not measured here | no, its test pins that | before storing, as the last step |
| `emitBinary` | writes numbers for functions, types and globals | only those numbers | 2,813 of 2,942 bodies are the same bytes. The other 129 call the added helper, whose number follows the program's functions |
| wasm-opt, only with `-O` | bodies and types | yes | not for a library |

**So a finished library can be stored.** What has to hold:

1. The steps run on the library, in this order, before its bodies become bytes. The helper of `specializeNumberRegions` is then a
   function of the library, and all 2,942 bodies can be copied.
2. The types are stored **as emitted**, because a program compares its own with them. The linker runs the two type changes over the
   whole list. Each type is changed by itself.
3. The answer to `internalGcCarriers` is fixed when the library is built. A program that would answer no is refused with a name. The
   comparison of types needs the signatures of all functions whose reference is taken, so the library states its own.
4. The library decides the property steps, not the program. The 11 functions come from a program (two lines) that has no property read
   with a base check: there a shorter variant of the step ran.
5. The program's own functions go through the per-function steps as today.

**What is lost** are the steps that give up. In the loop (2 million rounds, round 2, load 5) the median is 209 ms on the library and
191 ms from source: 9 % slower. Both reasons are in the recognition of two runtime functions, not in the linking: ordinary
programs with a TypedArray or `new.target` lose the same steps (#8782). A start on the
library takes about 2 ms more.

**A gap for the runner:** with `exceptionKindExport` a program on the library is refused: `image lacks inspection:flat`. A library is
built without the exception reader, whatever its options say, and the program may not add the reader's types. The runner sets
this option for every file, so nothing can be linked there until the library holds them or the program may.

### Acceptance

- The 52 files of #8373 give the same verdict with `temporal` and `temporal:source`, and the 26 files of #8635 do where the source
  fits the limit.
- A Temporal file that computes a lot is timed in both forms, and the issue says whether the last step has to run on the library.
- With four workers at once: median under 10 s, every file under 30 s.
- Files that do not name Temporal: same bytes, same verdicts, no measurable extra time in the worker.
- A library of another compiler is a miss. A changed byte is refused by name. Each has a test.
- One full run by hand before the daily run uses it: under 1 % refused by the library, nothing lost elsewhere.
- Quality: one function gives path and key. No path, feature or file name is compared to find out who needs the library. Three
  copies of "fetch once" become one.
