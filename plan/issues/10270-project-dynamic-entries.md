---
id: 10270
title: Include selected lazy ES modules for computed project imports
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: testing
goal: npm-library-support
related: [10263]
---

## Reproduction

The Stylelint package entry starts but linting rejects with Cannot find module. It loads a formatter
through a literal dynamic import and rules by computing a relative path from a rule name.
The on-disk graph currently follows only static declarations and require calls.

## Plan

Let a caller declare the bounded set of dynamic ES entries in the project graph. Resolve their
dependencies normally, preserve lazy evaluation and error semantics, and compare the actual
CSS warnings for an empty and a valid stylesheet with Node.

## Results

A fixture with a shared mutable counter returns 0 before its first import and 42 after
the imported rule and its dependency run. A second call observes exactly one module
initialization. An on-disk sibling outside the list rejects with TypeError. An entry
without any dynamic imports receives no extra files. Invalid roots fail resolution.

With the JSON formatter and no-empty-source explicitly included in the public
Stylelint 17.14.1 probe, the lint call advanced from a missing module to a separate
unimplemented console.assert in assertString. This establishes a loader improvement
only. No score was changed.
