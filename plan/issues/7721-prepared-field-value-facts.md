---
id: 7721
title: "Preserve proven own data field values through prepared IR legalization"
status: done
completed: 2026-12-25
sprint: current
created: 2026-12-03
updated: 2026-12-25
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
goal: ir-full-coverage
depends_on: []
---

# Preserve proven own data field values through prepared IR legalization

## Evidence

Acorn `curContext` repeatedly reads a field and indexes its value. Of 612 direct `findOwn` samples in the audit profile, 123 came from `curContext`. Knowing the numerical type of the key alone cannot determine what a field read returns. A getter can change the result or modify other state.

The audit used the local Acorn worktree based on `20041898706b` on 2026-12-03. It includes local prepared-IR work. Profile counts apply to that build.

## Implementation

Introduce a bounded field fact before dynamic legalization. Derive it from a structurally identified receiver and an own data field. Consume the fact in production. Invalidate conservatively across writes, escapes, control flow and unknown effects, according to the proof's scope.

## Acceptance

Demonstrate the eliminated operation on a positive fixture and retain observable behavior when the proof fails, including getters and aliases. Record the actual scope on Acorn. A general guarded layout for parser receivers and dense arrays requires separate yield evidence.

## Update an authenticated own data entry in place

Prepared `[[Set]]` already finds the receiver's live own entry and checks
that it is writable data. Write only its payload once those checks and the
fixed-bag check succeed. The previous ordinary path sent `{ [[Value]] }`
through the descriptor definer, which found the same entry again. Share the
payload store with the function-property writer. Keep the existing array
exotic define, virtual-first String wrapper define, accessor invocation,
and inherited or missing property paths. This only reuses the result of the
current lookup. No descriptor survives a user call or another assignment.

A broad fixed-index Wasm counterfactual covered 519 read and 56 write sites
with matching layouts on the sampled corpus. It replaced 4,154,934 of
6,632,181 reads and 406,116 of 958,332 writes during a self-parse. Those
binaries saved 2.7–5.0% elapsed in the two paired rounds. A separate set-only
probe counted 715,227 eligible own data updates per warm parse and saved
3.27–4.74% on that earlier baseline. Both probes matched 23/23 reference
ASTs. They estimate headroom on those artifacts. The source change here
implements the authenticated writes only.

The production comparison used the same Acorn 8.16.0 source (`efb0124a…`)
and the ES2025/module self-parse on Apple M4 with Node 25.9.0. Two fresh
processes used opposite lane orders, with seven warmups and 31 measured
parses per lane and order. The JS lane's elapsed time defines 1× throughput.
All Wasm runtime lanes used the same Binaryen O4 configuration, excluding
the unsupported flatten pass for `try_table`.

| Lane | Warm parse, median ms (forward / reverse) | Throughput vs V8 | First parse ms | Wasm module compile ms | Wasm instantiate and initialize ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Acorn JS on V8 | 4.00 / 4.05 | 1.0000 / 1.0000× | 14.63 / 15.10 | — | — |
| Old direct Standalone Wasm | 72.61 / 71.99 | 0.0551 / 0.0562× | 217.88 / 185.34 | 6.65 / 6.73 | 20.61 / 20.89 |
| Prepared IR before direct `.call` | 235.17 / 231.82 | 0.0170 / 0.0175× | 1470.19 / 1469.37 | 15.61 / 16.97 | 42.12 / 45.07 |
| Prepared IR with `.call` and decimal formatting | 223.18 / 220.27 | 0.0179 / 0.0184× | 1572.59 / 1428.76 | 15.92 / 17.33 | 41.89 / 48.36 |
| Prepared IR with the own data update | 217.67 / 216.04 | 0.0184 / 0.0187× | 1507.79 / 1513.73 | 15.92 / 18.74 | 41.69 / 42.96 |

The source Set change reduced paired median elapsed time by **2.17%**
(0.97830×, 57/62 wins) against the `.call` and decimal control. The prior
step reduced elapsed time by 4.95% (60/62) and the two steps together
reduced it by 7.38% (61/62) against the pre-`.call` lane. Harness setup
including all five lanes took 274.10 / 289.67 ms. The V8 lane's import took
4.17 / 3.78 ms. Offline compilation of the full candidate JS driver and
corpus took 258.46 s, then O4 took 161.31 s. The old direct builder used
10.45 s plus 47.10 s of O4 for the self-parse driver alone. Offline build,
harness setup, module compilation, initialization and parser execution
were recorded separately.

The Session B build includes other compiler and runtime improvements.
The Set-only frozen production compiler (`68b73c71…`) and the matched
control (`80f2c057…`) differ by the Set patch. The raw candidate changed
one of 1,114 Wasm function bodies, the Set adapter (500 → 526 bytes). The
raw and O4 (`f28890a1…`) candidates both matched 23/23 exact ASTs with zero
imports and zero Prepared abort bodies. The optional full Prepared
validation produced byte-identical raw Wasm. Three required-Prepared
regression fixtures passed for ordinary descriptors, reentrant setters and
array/String behavior. An earlier source differential on 13 original
property files across ECMAScript editions kept 11 passes and the same two
refusals on each side. All 15 comparable emitted variants validated and
had changed code. These Acorn results measure the combined Session B
compiler before and after the Set change. The upstream patch uses the
existing descriptor owner to identify the virtual-first String layout.

### Independent upstream verification

The port uses upstream `84e82a7326f1` from 2026-12-03. It selects the
String wrapper type from the existing authenticated descriptor owner.
The ordinary and array positive controls emit changed import-free
Prepared Wasm and return the same results. Four JS-host and four direct
Standalone controls preserve bytes and diagnostics. The three new
source tests cover own attributes and value identity, reentrant accessors,
and Array exotic updates. TS7 passed. The wider focused run passed 151
of 152 checks. Its String descriptor post-completion mutation check
failed identically on upstream before the change. Two independent String
wrapper assignment probes hit the same upstream trap before and after.
The full Session B regression fixture covers the working String path.

## Status check 2026-12-25 (#9516)

Closed. On main 552b9ba5a3, the work is on main with `08f90c5760` (2026-12-03); covered by `tests/prepared-own-data-assignment.test.ts`.
