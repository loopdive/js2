---
id: 7796
title: "Complete ASCII identifier scans in Prepared standalone"
status: done
created: 2026-12-05
updated: 2026-12-08
completed: 2026-12-08
priority: high
horizon: s
feasibility: medium
reasoning_effort: medium
task_type: performance
goal: ir-full-coverage
related: [7693, 7754, 7755, 7795]
sprint: current
---

# Complete ASCII identifier scans in Prepared standalone

The existing ASCII prefix scan advances the cursor, after which Acorn still executes the loop exit and the string slice. A closed source module can prove when the original function would return that slice after a nonempty ASCII run.

## Implementation plan

- Extend the existing ASCII loop analysis with the terminal slice and the exact loop exit. Keep source proof in analysis and move the prefix emission into the same lowering module as the new completion.
- Reuse the native prefix runtime for receiver, position, input, method identity and UTF-16 checks. The completion verifies the original start, empty accumulated word, terminal character or EOF and live slice method. Use the same backing view constructor as native substring.
- Preserve the original loop and return for replaced methods, escape sequences, Unicode and unchecked exits. Keep the existing quality, size and compatibility gates.

## Verification

- With the whitespace and comments candidate active, the paired median warm Acorn self-parse improved by 3.07% and 4.33% to 55.33 ms and 54.88 ms, versus 3.30 ms and 3.26 ms on V8. The counted build completed 16,191 of 16,199 attempts natively.
- The combined raw and optimized binaries matched 23 exact Acorn AST cases and the Deno core AST. The optimized candidate matched all 41,889 Acorn token labels and spans plus EOF. Eight focused tests passed.
- On the public Acorn integration, the final independent candidate improved paired warm self-parse by 2.65% and 2.71%. The respective control, candidate and V8 medians were 59.41, 57.77 and 3.35 ms, and 59.54, 57.89 and 3.30 ms. Each order used 60 paired blocks.
- The independent raw and optimized binaries each matched 23 Acorn AST cases and Deno. The optimized candidate matched all 41,889 Acorn token labels and spans plus EOF. The compiler recorded zero abort bodies and both modules had zero imports.
- The independent candidate passed six focused tests. All 42 compatibility pairs across the three existing routes were byte-identical.

[Coordination and combined measurement](https://github.com/loopdive/js2/pull/7526#issuecomment-7438792367).
