---
id: 8291
title: "Expose live buffer and collection Symbol.toStringTag properties in standalone IR"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7932, 7933, 8231]
assignee: "ttraenkler/codex"
---

# Expose live buffer and collection tags

The Prepared realm could format a collection or buffer name while the actual
prototype lacked the corresponding symbol descriptor. Direct reads and
descriptor checks therefore failed. Returning an unconditional name after
adding the property would still ignore deletion and replacement.

Seed the configurable, non-enumerable, non-writable data properties on
ArrayBuffer, DataView, Map, Set, WeakMap and WeakSet prototypes. Keep the
shared TypedArray accessor. When symbols are available, read the tag once
with the actual receiver and use the built-in tag for a non-string value.

## Verification

- Compare the six prototype descriptors against the ES2015 Test262 cases.
- Check deletion, getter receiver, call count and non-string fallback against
  a fresh Node realm, including a deliberately wrong answer.
- Compare the complete ES2015 toStringTag selection and the ES5 Object
  controls against the same main revision with the standalone IR runner.
