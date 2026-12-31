---
id: 9725
title: "Immutable ArrayBuffers and modules imported as bytes"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-26
completed: 2026-12-26
priority: high
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: ir
language_feature: immutable-arraybuffer, import-bytes
goal: spec-completeness
related: [8168, 8571, 8692, 8902, 9014]
# 2026-12-26: rows and selectors of the new members in the realm's one table of members, which has no part to split off.
loc-budget-allow:
  - src/runtime/contracts/native-realm-catalog.ts
---

# #9725: immutable ArrayBuffers and modules imported as bytes

## Problem

66 of the 239 test262 files of the editions that still fail on main ad4eeb672 (CI's status report of 2026-12-26 07:21
UTC) use one of two features of ES2027 that the IR path does not have:

- [immutable ArrayBuffers](https://tc39.es/proposal-immutable-arraybuffer/): `transferToImmutable`, `sliceToImmutable`,
  the getter `immutable`, and the refusal of every write to such a buffer;
- `import bytes from "./file" with { type: "bytes" }`, a Uint8Array on an immutable buffer.

## Implementation Plan

**Representation.** A buffer's carrier says in its `element` slot whether it is resizable (0 or 1). An immutable buffer
holds 2 there, so no carrier grows. Only a realm that holds one of the two methods asks for the third value at a write.

**Contracts.** `js.object.transfer-array-buffer` takes the kind of its answer (fixed, as the source, immutable) in place
of a Boolean. New are `js.object.buffer-slice-immutable` and `js.object.buffer-is-immutable`, of a buffer or a view.

**Where a write is refused.** In the realm's kernel: the element write, [[Set]] of the chain, [[DefineOwnProperty]],
detach, transfer, and the species result of `slice`. In the IR, behind the program fact `immutableBuffers` (the source
names one of the methods): `requireMutable` throws for the methods that validate for write access (`sort`, `reverse`,
`fill`, `copyWithin`, `set`, `setFromHex`, `setFromBase64`, the DataView setters, the writing functions of Atomics,
the results of a species, `from` and `of`); `whereImmutable` answers `false` for [[Set]] and [[DefineOwnProperty]].

**Bytes.** `src/shared/contracts/typed-module.ts` has the module types JSON and text already. A bytes module is one more:
the file is read as one character for each byte, and the module makes the array from Base64 text. The loaders ask
`typedModuleEncoding` how to read a file. CreateBytesModule makes the value of the intrinsics when the module is loaded,
so startup runs the bytes modules before all others (`isMadeAtLoad`): no code can have replaced `Uint8Array` or its
methods by then.

**Quality.** One question for all writers in the IR (two helpers in `dynamic-array-like.ts`), one in the kernel
(`realm-immutable-buffer-bodies.ts`); no second transfer algorithm.

**Acceptance.** The 66 files pass, the neighbouring files keep their verdicts, and a program without buffers
compiles to the same bytes. A program with buffers may grow by the names of the new members, because its realm says by
name what it leaves out.

## Result

All 66 files pass on the IR path, standalone.

**Not included.**

- A bytes module that `import defer` names is made at its first use, not at load, and so reads what the program has made
  of `Uint8Array` by then.
- `compileProject` finds its files through TypeScript, which resolves no import of a file it does not know
  (`./data.bin`), so bytes modules work for `js2 run` and for programs given as sources, as text modules do.
- `node:fs` reads into a view on an immutable buffer (issue 9485's copy): Node has no such buffers to agree with yet.
