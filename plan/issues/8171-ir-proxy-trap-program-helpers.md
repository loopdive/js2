---
id: 8171
title: "Prepared IR path: one program-level helper function per trapped Proxy internal method instead of inlining the trap machinery at every site"
status: backlog
assignee: ttraenkler/claude-es2015-w14
created: 2026-12-19
updated: 2026-12-19
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: Backlog
related: [8158, 8166, 8039]
---

# #8171 — program-level helpers for the Proxy trap machinery

## Problem

In a program that holds a proxy, every static site of a trapped internal method (`Object.getPrototypeOf`,
`Object.getOwnPropertyDescriptor`, `Object.defineProperty`, `Reflect.defineProperty`, …) inlines the whole machinery
of `src/ir/program/dynamic-proxy.ts`: the forwarding walk over proxy targets, the trap lookup and call, and the
invariant checks against the target. The code grows linearly with the number of sites.

Measured (binary bytes, `var p = new Proxy({}, {}); var o = {};` plus the sites, base → branch of each slice):

| site | slice | base per further site | branch per further site |
| --- | --- | ---: | ---: |
| `Object.getPrototypeOf(o)` | #8158 (`.tmp/rv/size2.mts`, main bedad052d) | +165 | +559 |
| `Object.getOwnPropertyDescriptor(o, "x")` | #8158 (same) | +194 | +961 |
| `Object.defineProperty(o, "a", { value: 1 })` | #8166 (`.tmp/rv/size.mts`, main ab39d8638) | +225 | +825 |
| `Reflect.defineProperty(o, "a", { value: 1 })` | #8166 (same) | +1,310 | +2,305 |

A program without a proxy is unchanged by both slices.

## Direction

Emit one function per trapped internal method per program (operands in, the method's answer out) and call it from
each site, so a site keeps only its own steps (ToPropertyKey, ToPropertyDescriptor, the static's answer). The
legalization emits no program-level helper functions today; this issue adds that mechanism for the proxy family
first. Needs an `## Implementation Plan` with a measured size table before code.
