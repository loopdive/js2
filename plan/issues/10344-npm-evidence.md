---
id: 10344
title: "Make npm comparison failures and unexecuted tests observable"
status: in-review
sprint: Backlog
created: 2026-12-28
updated: 2026-12-28
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: bugfix
area: testing
goal: npm-library-support
parent: 10339
related: [10067, 10244, 10301]
assignee: "ttraenkler/codex"
---

# Make npm comparison failures and unexecuted tests observable

## Problem

The 2026-12-28 report at d06378f37a includes 78 entries. Three are type packages. Of the 75 remaining entries, 60 have a workload whose operations all compare equal, six diverge and nine lack a comparison. Of those 60, 38 were checked with three calls each. A matching workload is not a full-package pass. For jsdom, 6 of 318 discovered tests ran. Jest reports 355/356 with 355 executed and 3,288 discovered.

- Both ajv and zod returned [object WebAssembly.Exception] in all three operations. `tests/dogfood/popular/evidence.mjs` loses the cause by converting the thrown value to a string.
- isexe returned 0 for two executable paths. The controlled-access fix belongs to [the pending isexe change](https://github.com/loopdive/js2/pull/10091). Other lanes also own [ajv](https://github.com/loopdive/js2/pull/10058), [iconv-lite](https://github.com/loopdive/js2/pull/10065), [find-up](https://github.com/loopdive/js2/pull/10081) and [jsdom](https://github.com/loopdive/js2/pull/10074).
- react-dom reported 2,863/2,865, axios 229/231. Map these to the original test cases before attributing the differences.

## Implementation Plan

- Trace the producer and consumer of the per-call evidence. Preserve useful context on a guest exception without reusing an instance after a trap. Do not mask an unavailable guest error as success.
- Keep measured, executed, admitted, unavailable and discovered counts distinct where they differ. Check the actual site and report against a small sample, an upstream suite with unavailable cases, and a mismatch. Preserve legacy report compatibility.
- Retain the package pins and inputs. Link package-specific follow-ups to their owners. No fabricated numbers or manual edits to generated results.

### Source boundaries and acceptance

- In `tests/dogfood/popular/evidence.mjs`, keep the active instance with its batch function. Resolve
  a throw through its own tag before the next seed starts. Share the existing harness renderer and
  recorded abort site with `scripts/generate-npm-compat-report.mjs`. Preserve the input number,
  expected value and any successful controls. A guest throw remains a failed case. A failed
  restart or unavailable oracle remains unscored.
- In `scripts/lib/npm-compat-correctness.mjs`, keep the existing three verdicts and explain a
  missing execution separately from an incorrect return value. In
  `website/components/npm-compat-chart.js`, show the respective counts, first failed input and
  whether it threw. Report the first failing file and case where the committed suite has that
  evidence. Keep registration sites distinct from cases expanded in a loop.
- Test the original module, restarts with a different tag, unavailable error text, mixed outcomes,
  and an exception in setup. Test the chart on historical and current data with escaped output,
  a small API workload, missing infrastructure and a scored case without an execution result.
  Compare a focused pinned Zod run with the stored cases. Do not refresh the published benchmark.

### Package-specific evidence

The report at `ea111ca3a8317f` retains these paths and test names in `playground.files`. The
diagnostic is the first one recorded per file, so a second failure may have a different cause.

- React DOM has two failures in `packages/react-dom/src/__tests__/ReactUpdates-test.js`. They
  are “prevents infinite update loop triggered by synchronous updates in useEffect” and “prevents
  infinite update loop triggered by too many updates in ref callbacks”. The file reports
  `assertion 1 toEqual mismatch: object != object`.
- Axios has two failures in `tests/unit/platform.test.js`. They are “should generate a string of
  the specified length using the default alphabet” and “should generate a string using only
  characters from the default alphabet”. The file reports `called value is not a function`.
- Jest reports 358 admitted cases, two native failures excluded, 356 scored and 355 executed.
  In `packages/jest-util/src/__tests__/errorWithStack.test.ts`, “calls Error.captureStackTrace
  with given callsite when capture exists” has a compile error. The stack starts with
  `AbstractObject.read` in `src/ir/analysis/object-flow/objects.ts`. The committed report has no
  guest return value for that test.
- The [Ajv change](https://github.com/loopdive/js2/pull/10058) targets template parameters of
  generated validators. The earlier Zod work on dynamic Function calls (10097) and compile
  budgets (10278) is complete. There was no open PR naming Zod when checking the regression.

## Verification

Run the focused Zod comparison with Node 25.9.0. It uses the lockfile's Zod 4.6.7 and the
original inputs "x", "ok" and "good", with expected results 0, 1 and 1.

```sh
node --import tsx scripts/generate-npm-compat-report.mjs --no-write --only zod --perf-only \
  --lane standalone-dynamic --partial-output .tmp/zod.json --inspect-binary .tmp/zod.wasm
```

- 64 focused tests passed across the comparison fixtures, suite summaries, verdicts and real
  chart components. Two independently instantiated Wasm modules threw the payloads 42 and 43
  from different tags. The next input matched Node. The private-tag fixture reports the payload
  as unavailable. A failed initialization reports its own payload without assigning a score.
- Rendered the 78-entry committed report in JSDOM. The chart separated 38 of 50 matching API
  sample sets from the other 25 runtime packages, retained the earlier measurement separately,
  and showed the first failed input of isexe, the unavailable setup of jsdom, and the failed test
  names for Jest, React DOM and Axios. Recomputing the three verdict counts from the same
  inputs gave 60 matching selections, six divergences and nine unverified results.
- The [find-up PR](https://github.com/loopdive/js2/pull/10081) includes the restart logic already
  on main. Keep it intact. The separate isexe and private-storage PRs change package setup.
  Neither this report change nor the focused probe updates any package pin or committed result.

### Follow-up to the focused run

With the original benchmark options, both the raw and optimized Zod guest failed all three
inputs. Neither exported an exception tag or a text reader, and the engine supplied no stack.
The unavailable-payload result was accurate, but a newly built sample can say more.

Forward the existing `exceptionKindExport` option in `src/benchmarks/prepared-compile.ts`, only on
request. Keep the existing measured build unchanged. When a focused `--perf-only` run also
requests `--inspect-runtime-errors`, replay unreadable guest throws through a separate compile
with the readers enabled. Print the diagnostic to stderr. Its answers, binary size and timings
must never replace the uninstrumented record. Verify both paths on the same throwing program,
then replay the pinned Zod inputs.

```sh
node --import tsx scripts/generate-npm-compat-report.mjs --no-write --only zod --perf-only \
  --lane standalone-dynamic --reuse-standalone-binary .tmp/zod.wasm \
  --inspect-runtime-errors --partial-output .tmp/zod-replay.json
```

The measured Zod binary was 6,422,802 bytes and threw when checking the checksum. It had no
speed result. With a smaller throwing control, the regular build was 22,701 bytes and had no
readers. The diagnostic build was 23,005 bytes and reported `TypeError: bad input`. The control's
original 2/3 measurement and unavailable payload were unchanged after the diagnostic call.
