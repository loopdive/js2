# TypeScript 5.9.3 — check and emit

This is the workload from the local native LLVM experiment called **418**.
Each invocation creates a program with a virtual library and 40 blocks, runs
`getPreEmitDiagnostics` and emits JavaScript. The upstream result contains
the count (40), first and last diagnostics and **all** the JavaScript.
The complete answer has 21,738 UTF-16 code units. The npm compatibility
`transpileModule` row measures a separate operation.

[Source and MIT license](https://github.com/js-runtimes/js-runtimes.github.io/blob/3e3bab3d575dad4dfdfb649b2f6feac3ee8ead06/fork/bench/programs/typescript.js)
are preserved in [workload.mjs](workload.mjs) with an optional verification result.
The upstream Git blob is `1194a651247ac7f07277e69eaecfa73efbf48436`.
The harness checks the installed compiler's SHA-256 and the archived UTF-8
answer digest. Each build resolves the graph from the current checkout.
An extra untimed call appends the 40 diagnostic codes, start offsets and
flattened messages in order, one line per diagnostic. Its 24,242 UTF-16
code units include the original answer. Node and Bun AOT verify this
result against the same pinned UTF-16LE SHA-256 (`diagnosticAnswer` in
`report.json`). The raw module and native executables must match Node
code unit for code unit. The driver and guest have changed, so rebuild
older artifacts before comparing them.
The historical compiler changes and binaries are separate from this benchmark.

## Run

From a clean checkout after `pnpm install --frozen-lockfile`, use Node
25.9.0. The native steps need macOS or Linux with clang and its matching
`llvm-profdata`. The original comparison used LLVM 22.1.8 and Bun 1.5.0.
Set `CC` to clang's path if the default compiler differs. Use new output
directories and trusted binaries on the same machine.

```sh
driver=benchmarks/typescript-check-emit/run.mjs
mkdir -p .tmp
node "$driver" reference
node --import tsx --test benchmarks/typescript-check-emit/run.test.mjs
node --import tsx "$driver" fixture .tmp/ts-small
```

The tests resolve the TypeScript graph. On macOS and Linux a small native
test changes one code unit in round six and checks that verification fails.
The fixture command passes a short string with a surrogate pair through the same
entry, linear Wasm checks, native training and output reader. The comparison
rejects fixture results.

To check the Bun reference independently of LLVM, put Bun 1.5.0 on
`PATH` and run

```sh
JS2_TEST_BUN_AOT=1 node --test --test-name-pattern=Bun benchmarks/typescript-check-emit/run.test.mjs
```

This compiles the full workload with `bun build --compile --aot` and
checks its answer against Node. The standalone `--compile` flag by itself
only requests a bundle. The driver requires one AOT build ID in the
compiler output and the same 16 bytes in the executable. It rejects a
missing or changed ID, runtime version mismatch or changed executable.
`report.json` records the compiler path, SHA-256, version, revision,
arguments and build ID under `bunAot`. The `bun` record identifies the
measured executable. Use the same harness files across all builds.

**Expensive, manual run.** Allow several GB of disk, more than 12 GiB of
available memory and potentially hours per build. The compiler worker has
a 12 GiB V8 heap limit and a two-hour timeout. Run builds sequentially.
Let the machine settle before comparing.

```sh
node --max-old-space-size=12288 --import tsx "$driver" build .tmp/ts-pair
node "$driver" compare .tmp/ts-report .tmp/ts-pair
```

To compare several commits, repeat `build` with these same benchmark files
in each checkout. Every `build.json` must carry the same `graph` fingerprint.
It covers resolved sources, import edges, guest files and compiler options
before field ranking. Static and ranked builds can therefore be compared
even though their layout inputs differ. A missing fingerprint or a changed
resolution stops the comparison before timing. Supply all output directories
to one comparison, for example

```sh
node "$driver" compare .tmp/ts-matrix /tmp/main-pair /tmp/local-pair /tmp/integrated-pair
```

## Read the results

- `build.json` identifies the commit, host, toolchain, input digests, graph
  size, module and executable sizes and hashes. The compiler process time
  includes the Prepared compile. There is no wasm-opt step. As on the package
  lane, unsupported code throws if reached. A passing run covers these inputs
  only. A refusal, host import, trap or output mismatch fails the run.
- Both executables consume one linear module. The control uses the training
  callback's actual LLVM inputs, including the same prebuilt objects for
  function bodies exceeding 32 MiB. `controlMs` is the extra untrained compile
  and link time, excluding shared generation. `trainedMs` covers the native
  pair's elapsed time less that control, including instrumentation, training,
  input hashing, profile merge and the final optimized build. Training uses
  this workload. Treat the result as in-sample performance.
- Both `build` and `compare` first run each native executable once with
  `verify` in a separate process. It returns the twelve ordinary answers
  (seed 0, 521,712 bytes) followed by the extra diagnostic answer (seed −1,
  48,484 bytes). The driver checks all 570,196 bytes before timing. Reading
  every answer between timed calls could change when garbage collection runs.
  Training and timing retain the original twelve calls and summary format.
- `groups.jsonl` holds fresh processes in two balanced blocks. Each process
  times 12 calls. The first is cold, calls 1–4 are warmup, and calls 5–12
  give the warm arithmetic mean. JS checks every answer for stability.
  Native checks all lengths, then returns its final answer as UTF-16 for
  comparison. The raw module also checks batches of one and two invocations.
- `report.json` summarizes complete groups. For the first supplied build,
  `summary["0-trained"].vs.Node` is the median of matched V8 time divided by
  trained time. Above 1 means faster. `vs.Bun` compares with a fresh
  `bun build --compile --aot` executable. `0-plain` is the corresponding control.
  The primary score uses all eight warm calls. To see whether performance
  still shifts during that window, compare `warmMs` with `lateMs` and
  `vs.Node` with `vsLate.Node` (or `vsLate.Bun`). The late diagnostic uses
  the mean of calls 9–12 in each of the same processes, with the same
  paired ratios. Neither window discards spikes.
  Times are milliseconds. Native `init` measures `js2_prepare`. The process
  residual includes startup, harness and output, plus imports for JS.
  `peakKiB` reports peak RSS on native and Node. `endKiB` is an RSS snapshot
  on Node and Bun after the timed calls. Compare like memory metrics only.

## Measure the field order separately from LLVM training

Field training ranks eligible own properties by observed successful reads.
LLVM training uses execution counts to optimize the native code. These are
independent choices. Build all four variants from one clean commit on the
same machine. Keep each directory so an expensive ranking pass can be reused.

```sh
driver=benchmarks/typescript-check-emit/run.mjs
node --max-old-space-size=12288 --import tsx "$driver" rank .tmp/ts-fields
node --max-old-space-size=12288 --import tsx "$driver" build .tmp/ts-static
node --max-old-space-size=12288 --import tsx "$driver" build .tmp/ts-ranked .tmp/ts-fields
node "$driver" compare .tmp/ts-field-report .tmp/ts-static .tmp/ts-ranked
```

The first command compiles an instrumented Linear module and takes a snapshot
after one complete checker run, before the driver reads back the result. It
then verifies every UTF-16 code unit. The third command verifies the training
module hash, compiler commit, driver files and host, repeats the run and
requires exactly the saved ranking. Only the resulting names are supplied to
the new compile. The compiler checks field eligibility again. A missing or
empty profile fails the ranking step. Measured modules must have no field
counter exports.

Each build produces a plain executable and one trained with LLVM. The ranking
run is a separate build cost. Its time and module size appear in
`fields.json` and in the ranked build's `training` record. Charge this cost
once for a fresh ranked build. Keep the two LLVM variants separate when
comparing the effect of field order. Both training passes exercise the
benchmark input, so this measures repeated use of that workload.

For a small integration check use `fixture-rank .tmp/fields-small` and
`fixture .tmp/check-small .tmp/fields-small` with the same Node options.
The fixture changes a property into a getter and still returns the original
four-code-unit answer. It is rejected by `compare`.

### Hold the field ranking fixed across compiler commits

By default, replay requires the same compiler commit. To compare commits
with one trusted ranking, generate it with this version of the harness.
On macOS, record the SHA-256 of `fields.json` once in the producer checkout.
Keep the absolute path and the same 64 lowercase hex digits for every build.

```sh
fields="$PWD/.tmp/ts-fields"
pin=$(shasum -a 256 "$fields/fields.json" | awk '{print $1}')
```

In each checkout, run

```sh
node --max-old-space-size=12288 --import tsx "$driver" build .tmp/ts-fixed "$fields" --fixed-rank="$pin"
```

The host, harness, workload graph and options must still match. The driver
replays the instrumented Wasm and verifies the answer and ranking.
`build.json` records the pin in `training.fixedRankSha256`. LLVM training
and the plain control run for each build. `compare` accepts static and fresh
controls alongside fixed builds and rejects two different pins. Resolved
dependency paths count towards graph identity. To measure end-to-end retraining
cost, run `rank` afresh at each commit and include its time.

## Compile independent LLVM units together

Set `JS2_LLVM_JOBS` to a positive integer on the `build` or `fixture`
command. The default remains the synchronous driver. Older compiler
revisions support only that default. The opt-in mode uses the bounded
native scheduler and records the requested limit in `native.requestedJobs`.
The scheduler limits concurrency to the available processors. For example,
after collecting the ranking above, run

```sh
JS2_LLVM_JOBS=2 node --max-old-space-size=12288 --import tsx "$driver" build .tmp/ts-two .tmp/ts-fields
```

Compare with the serial build using the same profile. Check the Wasm hash,
LLVM inputs, tool version and complete answer before interpreting the
timings. The job limit applies within each LLVM stage. The two executables
share the same program order and the same prebuilt objects for large bodies.
Their compilation and timing are separate. More jobs can increase peak
memory. Keep the measurement machine idle for the comparison.

### Limit temporary LLVM source files

Set `JS2_LLVM_BOUNDED_INPUTS=1` with an explicit `JS2_LLVM_JOBS` to keep
each temporary `.ll` file only while clang compiles it. Leave the variable
unset for the default behavior. To compare both modes on the same module, run

```sh
JS2_LLVM_JOBS=2 node --import tsx "$driver" fixture .tmp/ts-files
JS2_LLVM_JOBS=2 JS2_LLVM_BOUNDED_INPUTS=1 node --import tsx "$driver" fixture-rebuild .tmp/ts-bounded .tmp/ts-files
```

In `build.json`, check that the second build reports `native.boundedInputs`
as true and that `native.inputs` matches in name, order and SHA-256 digest.
Both modes hash the precompiled object for each large unit. Compare
`native.pairMs` for the overall cost. Only bounded mode hashes the inputs
before training, so its `native.instrumentedMs` includes that work.
The driver rejects an older compiler that ignores the input callback. The job limit
applies to temporary LLVM sources. Object files, profiles, executables
and in-memory source text still need space.

### Reuse unchanged LLVM units between builds

With `JS2_LLVM_JOBS`, optionally set `JS2_LLVM_OBJECTS` to a trusted local
directory outside the output folders. For a small repeatable check run

```sh
JS2_LLVM_JOBS=2 JS2_LLVM_OBJECTS=.tmp/ts-objects node --import tsx "$driver" fixture .tmp/ts-first
JS2_LLVM_JOBS=2 JS2_LLVM_OBJECTS=.tmp/ts-objects node --import tsx "$driver" fixture .tmp/ts-next
```

In `build.json`, `native.objects` reports `training`, `control` and
`profileUse` separately. For each stage, subtract successful compilations
(`compiled`) from eligible LLVM units (`lookups`) to count reused units.
Zero lookups means no units were eligible or the store was inactive,
for example when clang could not be identified. Writes are best effort.
Start with an empty directory for a cold build and report repeat builds
separately.

Every build compiles the C driver, runs training, merges fresh counters
and links new executables. Reusing a profile-optimized object requires
the same compiler, flags and LLVM unit, plus byte-identical merged profile
data (`.profdata`).

## Retry after an interrupted native build

A fresh `build` always compiles the program. It writes `checkpoint.json`
beside `raw.wasm` after validating the Linear module and before invoking
LLVM. If the native build fails, wait for the process to exit and use a
**new** output directory. For a ranked build, supply the original ranking
directory again. For example, choose the matching retry below.

```sh
node --max-old-space-size=12288 --import tsx "$driver" resume .tmp/static-retry .tmp/ts-static
node --max-old-space-size=12288 --import tsx "$driver" resume .tmp/ranked-retry .tmp/ts-ranked .tmp/ts-fields
node --max-old-space-size=12288 --import tsx "$driver" resume .tmp/fixed-retry .tmp/ts-fixed "$fields" --fixed-rank="$pin"
```

For a pinned retry, reuse the original digest. For the small fixture, use
`fixture-resume` with the same arguments. Both `fixture` and `fixture-resume`
accept `--fixed-rank` with a ranking from `fixture-rank`. Keep
the checkout, dependencies, host, Node and clang unchanged. The retry
replays any field training and checks the compiler commit, benchmark files,
resolved worker input including options, reference answer, module bytes
and recorded timings. It repeats the full Wasm checks, then builds and
checks both executables. By default all native units are rebuilt. Only
the opt-in object store above can supply matching units across builds.
Only trusted local files may be used. The checks detect accidental changes.

`build.json` retains the original graph and compile times. On a retry,
`resume.from` identifies the source directory and `resume.validationMs`
covers resolving the graph through saving the rechecked module. It excludes
the reference run and field replay. Use the finished directory with
`compare` as usual. A lone module, ranking, incomplete checkpoint or
successful build cannot be resumed.

## Repeat only the native build

Use `rebuild` with a completed build to compare LLVM job counts or
object-store settings on the same Linear module. For example, after a
successful static build, run the following in the same checkout.

```sh
JS2_LLVM_JOBS=2 node --max-old-space-size=12288 --import tsx "$driver" rebuild .tmp/native-two .tmp/ts-static
```

Use a new destination. Pass the original field ranking directory and
pin, if any, as for `resume`. Use `fixture-rebuild` for the small fixture.
The driver checks the finished build record and all three artifacts,
revalidates the checkpoint and reruns the Wasm answer checks. Both native
programs are built and verified again, including fresh LLVM training.
The source directory stays unchanged.

In the new `build.json`, `resume.completed` is true. The Linear timings
describe the original build. Report `resume.validationMs` and
`native.pairMs` separately. Use a fresh `build` to measure a full compile
or to compare compiler revisions.
