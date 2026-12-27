---
id: 10064
title: "Run closed vm scripts in separate standalone realms"
status: done
sprint: current
created: 2026-12-27
updated: 2026-12-27
completed: 2026-12-27
priority: high
horizon: s
feasibility: hard
reasoning_effort: high
task_type: feature
area: ir
goal: npm-library-support
related: [5347, 8781, 9038, 9218, 9773]
---

## Problem

The original Jest isError and Redux isPlainObject tests import Node's vm
module. A missing binding loses three Jest callbacks and one Redux callback.
A fourth cross-realm Jest assertion catches any error and can pass with a
ReferenceError, even though its guest script must throw a foreign TypeError.
The sandbox in Redux needs the actual object created by the script.

## Implementation Plan

- Use the existing Node import join in src/node-library for unresolved vm
  and node:vm imports. Analyze direct calls with literal source and absent
  options. Reject uses outside the supported subset before guest execution.
  Preserve local modules, shadowed names and the original test callbacks.
- Give the generated module one private realm entry, sharing the existing
  copy reservation and realm-code emitter with the Test262 host. Keep guest
  bindings apart from caller names. Generalize the existing reservation
  counter and dispatcher lookup instead of duplicating either algorithm.
  Each fresh context receives a distinct WasmGC realm. Contexts are keyed
  by sandbox identity, with the original limit on live copies. Exhaustion
  must stop without reusing an existing realm.
- Limit script translation to operations with known completion and scope.
  Preserve the guest value and ordinary sandbox property effects. Reject
  unsupported syntax, unresolved text, options and escapes. No guest code
  executes in the host.
- Exercise real foreign brands, thrown TypeError identity, separate and
  reused sandboxes, setter identity, readonly properties, name collisions,
  unsupported requests and exhaustion. Check the original pinned Jest and
  Redux files with the standalone worker and unchanged callbacks.
- Quality criterion: keep the module-specific policy together, with one
  source of truth for the private entry, one call-count analysis, one guest
  source parser and one realm dispatcher. The backend must need no new
  object representation. No package name or fixture data belongs in the
  compiler.

## Result

The standalone worker passed all 20 tests of the pinned Jest 30.4.2
isError.test.ts and the Redux 5.0.1 isPlainObject.spec.ts callback with
all seven assertions. The cross-realm callbacks and package sources were
unchanged. The focused test file passed 23 checks, including the actual
foreign TypeError, shared sandbox identity across both import spellings,
and stopping at exhaustion. The TypeScript 7 type check passed.

Support is limited to direct calls from ESM imports. A literal Script can
evaluate a closed value, including construction with realm intrinsics in a
fresh default context. An explicit sandbox also supports a single ordinary
binding read or assignment of a closed value. Its properties can shadow
intrinsics, so such scripts cannot name a constructor. Static unsupported
uses are diagnosed before lowering. At run time an absent sandbox binding,
an invalid sandbox, or a call beyond the reserved copies stops the program.
The reservation counts sites, known direct calls and bounded list walks.
An unbounded loop or repeated external call may exceed it. The generic
CommonJS loader and prebuilt Node image do not gain a vm module.
