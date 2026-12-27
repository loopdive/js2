---
id: 9793
title: "Save RegExp captures on the first write to an outstanding choice"
status: done
completed: 2026-12-26
created: 2026-12-26
priority: high
reasoning_effort: high
feasibility: medium
task_type: performance
area: compiler
language_feature: regexp
goal: performance
---

# Save RegExp captures on the first write to an outstanding choice

A trace of eleven dynamic marked inputs on 7cf0d262c57ce counts 7,614
SPLITs in 25,316 VM steps. Several consecutive choices can share the
same live captures until an instruction writes them.

## Implementation Plan

Separate the storage of a backtrack target from the copy of the
captures in src/runtime/wasmgc/values/regexp-vm-arms.ts. Use the existing
frame buffer and mark its saved state in the sign of the PC. In
src/runtime/wasmgc/values/regexp-vm-bodies.ts protect only the newest
choice on the first SAVE, CLEAR or potentially writing assertion. On
return to a saved choice restore its snapshot. A choice without a
snapshot must see the live values it had at creation. Reuse a single
write classifier, preserve the old emitter, avoid new frame fields,
and preserve the step budget. When a SAVE precedes a failing CHAR,
reject the pair before changing captures, charging both steps. If
only one step remains, leave the original budget handoff in control.

Check nested writes after popping a newer choice, lookaround, progress,
reverse matching, loop captures, pooled reuse and stack growth against
Node on both targets and both linkage modes. Measure copies in a
diagnostic module and compare complete uninstrumented marked runs with
the parent, V8 and direct Wasm.

## Implementation

Every pushed choice starts with an ordinary PC and live captures. At
the first possible write, the newest choice takes a private copy and
complements its PC. Popping that choice restores the values any older
unsaved choice still needs. A slot keeps its own buffer across reuse,
including after a subsequent run with no captures.

tests/issue-9736-regexp-frame-capture-storage.test.ts checks nested
rollbacks and the exact boundary between a miss at 1,373,200 steps
and a trap one step later. All 75 focused tests, 184 selected standalone
IR Test262 files, 12,768 interpreter comparisons and 65,824 dynamic
comparisons passed. Both targets produced all eleven expected HTML
strings. The direct marked module remained byte-identical.

The same eleven dynamic inputs with copy counters on WasmGC O4 used
297 frame saves and 187 restores, down from 3,294 and 2,523. These
counts exclude private snapshots across recursive assertions.

On Node 25.9.0, marked 18.0.2 dynamic O4, 64 paired batches of 440
documents in two processes with opposite module order, the combined
change reduced warm time by 5.11% on WasmGC and 4.15% on Linear.
The early miss alone cost 1.91% and 4.77%. The deferred copy alone
changed times by −0.18% and −2.01%. The combination won 53 and 57
pairs against 7cf0d262c57ce. The modules grew by 102 and 158 bytes.
