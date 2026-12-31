---
id: 10523
title: Keep individual expected numeric fields fast across unknown writes
status: done
completed: 2026-12-30
sprint: current
created: 2026-12-29
updated: 2026-12-30
assignee: ttraenkler/codex
priority: high
horizon: s
feasibility: hard
task_type: performance
area: ir
goal: performance
related: [9448, 9685, 10515]
---

## Problem

A constructor may initialize a numeric field on an object that escapes. One
unknown writer prevents a permanent proof. A change to that field should have
no representation cost for its neighbours or the next instance.

## Approach

Start with ordinary constructor records. Keep the existing shape, prototype
checks and map conversion. Select expected slots from the program's writes.
Keep proven sealed layouts unchanged. On the first incompatible value move
only that cell to storage on the receiver. Preserve moved values, including
null and undefined, across later writes and conversion to a descriptor map.
No hidden JS property, user callback or retry of the original expression.

## Acceptance

- Exercise constructor fills, literal and computed names, aliases, calls that
  mutate an active receiver, non-default descriptors, prototypes, enumeration
  and deletion. Check native and both standalone representations against JS.
- Compare generated code, size and timings with the unmodified base.
- Validate Octane, Acorn and affected test262 editions before merging.
- Global invalidation and native branch redirection are separate steps.

## Representation and scope

[Step 4 of the field plan](https://github.com/loopdive/js2/pull/8775#issuecomment-8191442932)
uses the ordinary object protocol. An instance that can escape still fails the
sealed class proof. On a constructor record it can retain numeric cells while
ordinary code uses the same keys, prototype and descriptor machinery.

- An i32 cell holds a signed i31 payload. Two values below that range distinguish
  absent and moved. A double uses two distinct bit patterns. Every incoming
  NaN, including either sentinel from a typed view, takes the side path.
- A fresh constructor can write a known fitting integer directly. A shared
  constructor filler must prove it at every caller. Other writes check both
  the new value and whether the cell has moved. The first incompatible write
  allocates one nullable array per affected receiver. The slot stays moved.
- Definitions, deletion and other operations that require the ordinary map
  transfer the current values and clear the corresponding fast storage.
  A moved cell containing JS null or undefined is still present.
- A numeric consumer may read the payload without creating a number object.
  Only private projections qualify. A loop with an invariant receiver can
  take a snapshot before its first iteration. The guard performs no JS calls.
  A potential effect invalidates the snapshot when control reaches that
  operation. A miss runs the pending reads in order, preserving getters and
  exceptions even when the caller is already running.
- Small programs pay for the record helpers only when a constructor provides
  two numeric keys that one loop reads and tests together, or when they
  already qualify for wide records. This prediction selects storage only.
  No receiver or type proof follows from it. Non-numeric and unselected
  fields retain the ordinary representation. Globals remain independent.

## Measurements on 29 December 2026

Use `node --import tsx benchmarks/expected-fields.mjs /path/to/main.mjs`.
The optional control is the same compiler entry from a clean checkout of main.
Create it there with `node_modules/.bin/esbuild src/test262/test262-prepared-entry.ts
--bundle --platform=node --format=esm --external:typescript --external:binaryen
--outfile=main.mjs` so it resolves dependencies from that checkout.
The fixture uses the same native builder for both compiler outputs. It checks
the result before accepting samples. The first measurement includes native
preparation, the warm samples exclude it. Wall time includes the harness.

M4, LLVM 22.1.8 at -O3, 65,536 iterations per call, 20 alternating groups,
30 warmups per process and the median of 21 samples. Times below are µs
per warm call. The middle column is a local control that forces the original
wide representation on the same small program. It isolates the effect of
layout selection. No experimental switch ships.

| Receiver | Main 4336d63c | Boxed wide record | Typed slots and projections |
| --- | ---: | ---: | ---: |
| Invariant | 317.56 | 100.00 | 50.00 |
| Rotate 64 | 347.75 | 133.88 | 117.06 |
| Rotate 64, one moved cell | 350.63 | 145.44 | 132.38 |

First-call times including preparation were 340.5 → 73.5, 371.5 → 139
and 377.5 → 159 µs. A repeat against 171c4584 also checked all 60 pairs.
The new helper code costs space. The Linear module grows from 126,941
to 137,340 bytes, the native program from 226,240 to 243,424 bytes.
This trade makes sense for the measured loops. Retain the size control
for programs without this pattern. LLVM vectorized the same one runtime
move loop in all three builds. The arithmetic loops stayed scalar.

With JS engines measured separately in 18 interleaved groups, the same
three cases took 39.09, 119.68, 125.51 µs on Node 24.24 and 37.32, 71.13,
77.65 µs on Bun 1.3.14 compiled with bytecode. Native took 50.00, 117.00,
132.09 µs. These are small field loops. They do not predict package speed.

## Verification on the original branch

- 112 tests across nine focused suites, including 24 cases in this issue.
  The public JS interface can write a string to a previously numeric field
  and change it again while a second instance and its other fields stay intact.
- A separate 13-seed differential run checked 512 updates per seed on each
  of WasmGC, Linear and native LLVM. Computed keys, descriptors, getter
  effects, deletion, integer boundaries and re-entry agreed with Node.
- 514 original test262 cases each passed standalone IR and Linear on
  171c4584 with this change. The selection covers Object.keys, hasOwn,
  hasOwnProperty, getOwnPropertyDescriptor and the named defineProperty
  cases. No complete-edition claim.
- DeltaBlue, NavierStokes, Crypto, Richards, RayTrace, Splay and Acorn
  produced 14 byte-identical validated modules against 171c4584.
  The two plain CLI pairs of #10511 also match main, with and without
  the original trigger lines. Stacking the change on #10512 in an
  isolated build preserves its four edited modules byte for byte.
  That earlier analysis change recovers the lost proofs. This step
  addresses the cost of the uncertainty left over.

## Integration on 30 December

Replayed the field representation after the wide reader and proxy changes.
The 24 expected-field tests pass on the combined source, including both
backends and a write through the external JS interface. The arithmetic
projection and its loop guard share one eligibility check. The ordinary
descriptor path remains available after a miss.

A conditional computed write through the general own-data helper can still
materialize the record. The field training follow-up (10649) checks a
matching live own slot before taking that path. The historical numbers
above do not measure that combination or the full TypeScript checker.
