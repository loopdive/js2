---
id: 10845
title: Reuse fixed realm prototypes in direct instance tests
status: done
completed: 2027-01-01
created: 2027-01-01
updated: 2027-01-01
priority: high
horizon: s
feasibility: high
task_type: performance
area: codegen
goal: performance
related: [7354, 8589]
assignee: ttraenkler/codex-astra-constructor-test
---

## Implementation Plan

Measure the cost of applying the bound-function walk and an observable
prototype lookup to a direct, unbound constructor with an immutable own
prototype. Share the existing proof with member reads. Keep method lookup
and the instance's live prototype chain observable, including proxy traps.

- Compare emitted programs and answers on three independent package drivers.
- Check primitive values, custom handlers, replacements and user constructors.
- Retain generic lowering for unknown targets and cross-realm calls.

## Implementation

- Shared the fixed-prototype proof in dynamic-realm-calls.ts with the constant
  member reader. A direct, unbound constructor in a single realm needs no
  dynamic prototype lookup or bound-function walk. The method is still read
  before inspecting the operand where symbols are admitted.
- Shared the single-function identity and Boolean builders in the method
  dispatch. The ordinary arm follows the live links of the operand.
- In general-uses.ts, retain both operands if a custom handler can run. On
  ff657ff22f, the existing 8589 custom-method case made a struct out of the
  right operand. The method read trapped in js.object.get. The case now passes.
- The descriptor test covers all 18 selected constructors in a realm with the
  wrappers enabled. Additional cases exercise an indirect symbol key, user and
  bound constructors, method changes, proxies and primitives.

## Validation

- 220 tests in 12 files passed. All 43 standalone Test262 files under
  language/expressions/instanceof passed in isolated processes.
- The type, formatting, lint, line, function, coercion, dead export and oracle
  checks passed. Independent review covered the ordinary path, dynamic symbol
  handling and object representation.
- Six extra probes passed on both revisions. Two probes that change the parent
  of the Set constructor trap on both, including the control that never tests
  an instance. This remains a separate limitation.

## Runtime comparison

Built all three targets from a shared IR on each revision without a training profile. Twelve rounds used fresh processes and rotated the order, reversing it on alternate rounds. Each process checked both complete answers. The timed interval excludes compilation. The table shows medians in milliseconds for the second call on Apple silicon.

| Zod, 200 iterations | ff657ff22f | This change | Faster pairs | File size change in bytes |
| --- | ---: | ---: | ---: | ---: |
| Native | 709.5 | 664 | 11 of 12 | -72,880 |
| Linear | 835 | 787.5 | 11 of 12 | -38,891 |
| WasmGC | 1,423.5 | 1,308.5 | 12 of 12 | -17,792 |

React server rendering and Lodash produced byte-identical programs on all three targets. Each control therefore needed one set of timings.
