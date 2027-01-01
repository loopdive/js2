---
id: 10931
title: Retain proven Boolean local types across loop backedges
status: done
completed: 2027-01-01
sprint: current
created: 2027-01-01
updated: 2027-01-01
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: medium
task_type: optimization
area: ir
goal: npm-library-support
related: [10854, 10929]
---

## Problem

The reference walk discards every local that a loop might write.
A loop can change a flag from true to false without changing its type.
Losing the type forces a general truth conversion even when every
possible assignment produces a boxed Boolean.

## Safety and scope

Require a non-null Boolean at entry and a proof for every write, including
nested branches and tees. Keep only the class. Forget the value, its
identity, its fields and any aliases. Preserve conservative handling of
unknown writes, exceptions and unproved incoming values. Observations from
the TypeScript workload can select examples but cannot justify a rewrite.

## Implementation

Only the emitting walk uses completed return proofs. Consider locals with
a proven Boolean at entry. Visit the nested lists of the loop only when
such a candidate is written. Each set or tee must directly follow a call
in its own list with a proven non-null Boolean result. Give each survivor
a fresh value with just that type. Retain the old conservative rule for
skipped lists. The existing conversion pass then reads the bit directly.

Keep weakening in the scanner. Each call site owns its argument facts
and allocates the list on first improvement. Reuse the shared predicates
for packed and scalar fields. An unknown field still counts as a
possible reference store.

## Evidence

In the 30-file TypeScript check-and-emit integration at `9875beb1e2e5`,
the linear module before LLVM contained 1,260,320 dynamic truth calls in
each of two warm runs. Of those, 17,214 at six sites across four locals
fit a conservative loop pattern in the emitted module. This is a way to
select examples. The earlier neutral pass may see different shapes.
A full checker speed change remains unmeasured.

Compare with `5f209a9944f5` on Apple M4, Node 25.9.0, clang 22.1.8.

- The positive test replaces one general check with a field read.
  Linear size goes from 201 to 192 bytes. WasmGC goes from 207 to
  212 bytes because the type cast and field access take more space than
  a call. All five negative modules stay byte-identical on both targets.
  Execute inputs 0, 1 and 2 before and after the pass. Check nullable
  results, unknown entry, a numeric zero, a null write and a catch.
- In the positive case and a rolling checksum variant LLVM already
  removes the small helper. Each pair has identical native text.
  In a separate synthetic stress test, let the helper select one of
  two equivalent implementations by the input's low bit. Accumulate
  each bit with a multiply by 33 and use the checksum to vary the next
  bit. Check inputs 0 through 63 against an independent computation.
  The indirect call disappears. Linear size falls from 295 to 240 bytes
  and native text from 10,408 to 10,256 bytes. For 131,072 calls across
  twelve alternating pairs, medians were 9.77 and 4.42 ms. This isolates
  a costly dispatch and says nothing about the frequency of that pattern
  in real applications.
- Time the reference pass over six modules per batch, each with 96 loops
  cycling through the six cases. In 48 alternating pairs after 16 warmup
  pairs, median batch times were 14.68 and 14.95 ms, with 23 candidate
  wins. In the earlier all-positive stress test the candidate took 11.6%
  longer by median paired ratio. The added walk costs work when many
  flags qualify. The machine was busy during both tests.
