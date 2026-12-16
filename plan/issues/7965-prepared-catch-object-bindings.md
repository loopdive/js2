---
id: 7965
title: "Prepared Standalone WasmGC: bind catch objects from the thrown value"
status: done
assignee: ttraenkler/codex
created: 2026-12-12
updated: 2026-12-12
completed: 2026-12-12
priority: high
reasoning_effort: high
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
related: [1552, 7928]
---

# Bind catch objects from the thrown value

On main `f40f3a1a793f`, 28 files in the official ES5 edition stopped at the
Prepared compiler's refusal of destructuring catch parameters. The original
tests exercise block-function declarations and their interaction with catch
bindings and eval.

Use the catch handler's exception slot as the source for object binding
initialization. Reuse the dynamic object-pattern lowering for property order,
defaults and abrupt completion. Keep the bindings local to the handler.
A nested array requires the thrown value's iterator. A default reading an
uninitialized binding requires a runtime ReferenceError. Refuse these shapes
until their respective operations can be represented.

## Verification

All 28 official ES5 files with the original catch refusal on main
`f40f3a1a793f` pass the original harness with verified IR-only execution
after this change. They still carry that refusal in the official ES5 ledger
at `2da12f18e650`. The all-edition comparison also covers catch parameters
used by nested generated source and later editions' binding-pattern tests.

The all-edition before/after run covers 75 originals across 53,575 scanned
files. In the 40-file ES5 subset, 36 gained a verified pass (20 compilation
errors and 16 runtime failures), with four unchanged refusals. Across all
75, 60 gained a verified pass. The other 15 kept their verdict. Seven
timeouts under load were repeated with a single worker and the same timeout.
