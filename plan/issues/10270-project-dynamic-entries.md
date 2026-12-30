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

## Implementation Plan

Let a caller declare the bounded set of dynamic ES entries in the project graph. Resolve their
dependencies normally, preserve lazy evaluation and error semantics, and compare the actual
CSS warnings for an empty and a valid stylesheet with Node.

Reuse `CjsLoaderGraph.visit` for explicitly selected roots. When the graph includes dynamic
entries, retain its relative paths in `keyedProjectGraph` using the existing common ancestor
calculation. A computed import matches a filename at runtime without a static resolution edge.
Check that a parent file loads by its own name, never by the absent local sibling's name, and
that projects without dynamic entries keep their existing keys.

An ES package's side-effect-only `.js` file with a computed specifier lost its module
goal in the virtual checker. A local probe refused the compile while the same text in
`.mjs` or with `export {}` rejected the import as expected. Keep the module goal at
the graph boundary without shifting source positions. Verify that an exception in a
selected module is observed only when the program requests it.

## Results

A fixture with a shared mutable counter returns 0 before its first import and 42 after
the imported rule and its dependency run. A second call observes exactly one module
initialization. An on-disk sibling outside the list rejects with TypeError. An entry
without any dynamic imports receives no extra files. Invalid roots fail resolution.

On Node 25.9.0, both review regressions failed before their respective fixes. The
computed parent and local paths returned reversed results, and the side-effect-only
module prevented compilation. All seven tests in the dynamic-entry and project-path
suites now pass. The parent resolves, its missing local sibling rejects with TypeError,
and the selected `.js` module rejects both requests with its original error message.

With the JSON formatter and no-empty-source explicitly included in the public
Stylelint 17.14.1 probe, the lint call advanced from a missing module to a separate
unimplemented console.assert in assertString. This establishes a loader improvement
only. No score was changed.
