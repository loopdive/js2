---
id: 10446
title: Share one guarded realm brand test across dynamic input kinds
status: done
created: 2026-12-29
updated: 2026-12-29
completed: 2026-12-29
priority: high
reasoning_effort: medium
feasibility: medium
task_type: performance
area: compiler
goal: performance
---

## Problem

The recursive object branch in clsx reads Array.isArray, checks its
identity and excludes primitive kinds one by one. The realm brand
operation already rejects values without the realm object layout.

## Implementation Plan

Reuse foldsBuiltinMember and argument lowering in src/ir/realm/realm-static-call.ts
for proven Array.isArray calls. Route them through the existing helper table
in src/ir/program/dynamic-value-legalization.ts and the same algorithm as
indirect calls in dynamic-array-species.ts. Keep proxy target traversal
and revocation checks. Share the guarded test in builtin-method-algorithms.ts
and remove duplicate kind dispatch for static brand queries.

Compare compiled results to Node on both backends in
tests/issue-10446-realm-brand-tests.test.ts, including replacement,
evaluation order, proxies and mixed kinds. Inspect emitted IR. Check
types and adjacent tests, then rotate native builds before and after the
change against Bun and V8 on identical sources with verified outputs.

## Implementation and evidence

The global binding analysis checks for unseen code. Where computed reads
obscure the keys, it combines the existing member and prototype proofs.
The array test uses the catalog arity and the normal source argument
order. Spread, mutable or shadowed callees still use the ordinary call.
Only IsArray follows live proxies. Other slot queries inspect the value
itself. The check for a revoked proxy still runs after all arguments.

On macOS arm64, 16 rotating rounds of js2 --native, Bun 1.5.0 compiled
and Node 24.24.0 produced identical checksums. Across eight alternating
kinds of input, Array.isArray fell from 2.61 to 0.98 ns per iteration,
ahead of Bun at 1.45 and V8 at 1.82. The two-array clsx case fell from
97.39 to 86.98 ns, behind both. A test worker was active. The native
code sections for these and the mixed case matched the rebuild against
ebd63c0e7a on both sides of the comparison.

The old computed rawJSON abort assertion also failed on 576e5bb967.
Its replacement compares the exact serialized number text against Node.
Both backends pass the dynamic input, order, replacement, proxy and
structural tests. The structural case includes an unknown key used only
as a truth test to exercise the complementary proof.
