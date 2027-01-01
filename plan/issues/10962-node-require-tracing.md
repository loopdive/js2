---
id: 10962
title: "Trace CommonJS requests with Node's diagnostics channel"
status: done
completed: 2027-01-01
assignee: ttraenkler/codex
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: medium
task_type: feature
area: testing
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [10956, 10637]
---

# Tracing CommonJS loads

## Implementation Plan

- Compare Node v24.24.0 and the prepared standalone loader at a7b4dc58faab
  on the two module.require files and four controls covering traceSync and
  subscriber changes. All six pass natively. The existing loader calls the
  resolver and cache directly without publishing the request.
- In scripts/node/lib/runtime/commonjs-load.js wrap the existing load once
  per require function when the program links diagnostics_channel. Delegate
  event order, context stores, return values and exceptions to the guest's
  TracingChannel.traceSync. Avoid allocating event data without subscribers.
- In scripts/node/lib/commonjs.mts and runtime/commonjs.js select the channel
  per program even with a shared library. Use the same loader for registered
  WASI guest files in src/node/resolve/guest-commonjs.ts. Keep validation,
  hook guards, require.resolve and module cache semantics intact.
- Check original tests and regressions covering nested loads, repeated
  cache hits, failures, context identity, resolution and unsubscribe.
  Verify generated library output and the browser build. Leave unrelated
  programs free of an extra diagnostics dependency.

## Result

Compared the same six original files in Node v24.24.0 at
`5ce7963b998f5e944b6f18def1dbe23e7e2e164d` on 2027-01-01. Both compiled
runs used the same list of 23 builtin modules and the same settings.

| File under test/parallel/test-diagnostics-channel- | Native | Before | After |
| --- | --- | --- | --- |
| module-require.js | pass | fail | pass |
| module-require-error.js | pass | fail | pass |
| tracing-channel-sync.js | pass | pass | pass |
| tracing-channel-sync-error.js | pass | pass | pass |
| tracing-channel-sync-early-exit.js | pass | pass | pass |
| tracing-channel-has-subscribers.js | pass | pass | pass |

The failure case previously received no events. The successful-load test
reported an unavailable internal dependency while comparing its HTTP result.
Both now get the original object via Node's own traceSync. The six measured
files have no missing modules, unverified observations or skips.

The [regression](../../tests/issue-10962-node-require-tracing.test.ts)
also compares registered guest files against native Node on both WasmGC
and linear WASI commands. It checks nested loads, repeated hits, resolution,
failure identity, context reuse within a request and unsubscribe.

A microbenchmark of the generated JS loader without a diagnostics import
took 468 µs before and 467 µs after per 100,000 cached loads (median thread
CPU of 61 alternating pairs after warmup on Node v24.24.0). This measures
the cached JS path only. No full Node suite or Test262 run.

The scope is the prepared loader and registered WASI guest files.
Statically rewritten CommonJS calls that bypass this loader still need
their own integration with the shared tracing channel.
