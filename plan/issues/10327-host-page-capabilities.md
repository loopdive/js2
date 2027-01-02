---
id: 10327
title: "Limit JavaScript host imports to explicit page capabilities"
status: in-review
sprint: Backlog
created: 2026-12-28
updated: 2026-12-28
priority: high
feasibility: medium
task_type: feature
area: runtime
goal: npm-library-support
related: [9168, 9298, 9909]
---

# Limit JavaScript host imports to explicit page capabilities

Checking whether a node belongs to a subtree leaves the rest of the JavaScript host object graph available.
The embedder needs to choose which data, functions and part of the DOM a compiled module can use.

## Implementation Plan

1. Make explicit grants the default for `page@1` in `buildCompiledImports` and `PageHost`.
   Keep the existing native bridge available to trusted programs by explicit opt-in.
2. Give the module views of granted data and DOM operations. Check subtree membership on use,
   including saved references, events and drawing contexts.
3. Exercise allowed operations and denied reads on both Wasm backends. Document how to migrate
   native APIs and show the same grants from the host and module perspectives on the homepage.

## Result

`PageGrants` owns the host views, `page-mount.ts` scopes DOM access and `page-drawing.ts` limits
canvas operations. An embedder still needs to constrain the effects of each function it grants.
The focused run passed 37 tests in eight files. The homepage widget wrote the granted language
on standalone and linear. It could read neither the parent nor a sibling panel nor local storage.

Regression coverage lives in `tests/page-ocap.test.ts` and `tests/page-ocap-program.test.ts`.
