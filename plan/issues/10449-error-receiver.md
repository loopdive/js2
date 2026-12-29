---
id: 10449
title: "Describe the receiver in strict delete errors without running user code"
status: done
completed: 2026-12-29
assignee: ttraenkler/codex
created: 2026-12-29
updated: 2026-12-29
priority: high
horizon: m
feasibility: hard
task_type: bugfix
area: host-interop
language_feature: node-builtins
goal: node-compatibility
sprint: current
related: [8853, 10440, 10445]
# The generated inventory mirrors the updated process prototype.
loc-budget-allow:
  - src/node-library/generated/node-files.ts
---

# Strict delete receiver diagnostics

Node v24.24.0's test-process-exit-code-validation.js expects the receiver
of a rejected delete to be named #<process>. js2 says object and stops
before any of the test's 34 child processes can run. A separate probe
shows V8 uses the constructor name for ordinary instances even if the
instance has its own string tag. Getters must stay silent.

## Implementation Plan

- Preserve the evaluated receiver of a failing strict delete in
  dynamic-member-access.ts and the shared property error function.
  Format it only on the exception path using data descriptors.
- Preserve the process constructor and prototype when process.js
  connects its lazy EventEmitter.
- Check the original property error tests and new getter and prototype
  controls in WasmGC and linear memory. Compare the original Node test
  with native Node in a combined build including the pending Node PRs.
  Measure output size and the cost of successful deletion separately.

## Result

The shared error function receives the original object and converted
string key. A data-only read uses the existing runtime lookup, stopping
at accessors. The diagnostic reuses the built-in tag formatter. A plain
literal with a proven unchanged prototype and names needs no lookup.
Both process implementations keep their own constructor. Registering
event listeners retains that prototype.

`tests/issue-8853-property-error-messages.test.ts` covers literals, custom
constructors, shadowing, computed keys, arrays and getters on both backends.
`tests/issue-10440-node-exit-code.test.ts` and
`tests/issue-9626-node-process-wasi.test.ts` compare the message, prototype
and exit behaviour with Node. In a separate build
with child_process, CommonJS returns and the WASI self-spawn grant,
the original Node v24.24.0 test completed with status 0. All 34 argument
tails and exit codes matched the native run.

A 2,000-iteration loop setting and deleting an own property returned
2,000 on each backend. The module grew from 21,824 to 21,827 bytes
for WasmGC and from 21,396 to 21,404 for linear memory. A read-only
control compiled byte-identically. The dynamic case still needs code
to inspect properties when the deletion fails.
