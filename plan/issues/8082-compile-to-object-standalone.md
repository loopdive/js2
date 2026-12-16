---
id: 8082
title: "compileToObject has no standalone path (blocks slice 3 of #8057)"
status: ready
created: 2026-12-16
updated: 2026-12-16
priority: high
horizon: m
feasibility: medium
task_type: feature
area: compiler
language_feature: compiler-internals
goal: architecture
sprint: current
parent: 8057
related: [8077]
---

# compileToObject has no standalone path (blocks slice 3 of #8057)

`compileToObject` (`src/compiler/output.ts`, `compileToObjectSource`) still
calls `generateModule` on the legacy gc/JS-host path and refuses
`target: "standalone"` ("unavailable until relocatable object emission
consumes the Prepared IR program"). Once slice 3 makes gc a compile error, the
relocatable-object API has no target left.

Blocking test (found by [#8077](8077-standalone-tests-half-a.md)):
`tests/error-reporting-catchpaths.test.ts` "anchors object emit throws in
compileToObject" is to stay on `target: "gc"` explicitly until this lands
(the pin is in #8077's hook-blocked patch, since that file's first case times
out on the loaded dev box).

## Implementation Plan

Decide before slice 3: either emit the relocatable object from the standalone
(Prepared IR) program, or retire `compileToObject` with the JS host mode
(then the test above is deleted). Project-lead decision needed.
