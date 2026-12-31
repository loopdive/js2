---
id: 10698
title: Verify exception instructions before printing optimized modules
status: done
completed: 2026-12-31
created: 2026-12-31
updated: 2026-12-31
priority: high
horizon: s
feasibility: high
task_type: performance
area: codegen
goal: performance
related: [7168, 9375]
assignee: ttraenkler/codex-astra-table-scan
---

## Implementation Plan

A local index followed by a comparison can look like an exception
instruction with a reference result. Treating the operand as an
instruction requests a text dump of the entire module. If printing
fails, the compiler discards a valid optimized result.

Search the code section one function at a time. For a candidate,
use the existing instruction reader to skip the locals and walk to
the byte in question. Continue from that position for later matches.
Keep the print and rewrite path for an actual instruction and for
input the reader cannot decode. Preserve the public byte array type.

## Verification

The valid local-index example failed the new regression test before
the change. Check that the optimized bytes survive a printer that
would fail on this input. Also check a reference result after a
misleading constant, an unknown opcode, actual printer failures and
timeouts, source maps and command argument rewriting.

The focused run passed 148 tests in 13 files. The optimized compiler
sample contained 123 byte pairs in 60 of 23,646 functions. An independent
disassembly found 2,801 exception tables, none with a reference block
prefix. The old check requested a dump. The new check retained the
optimized bytes. Resuming optimization of the same saved input reduced
the linear output from 149,712,229 to 137,662,875 bytes.
