---
id: 9213
title: "Texts built from pieces share one growing buffer, and whole numbers become text quickly"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
task_type: performance
area: runtime
goal: performance
---

# #9213 — Build text without an object per piece

## Problem

`s += "word" + i + ";"` in a loop, 600,000 rounds, takes 4 times as long as in V8 on the Prepared path (main
`28c6ba0ef8`, WasmGC, 4-core cloud machine, 2026-12-25). A profile shows three causes:

1. **Numbers.** `__ir_number_toString_native` is half of the time. Its fast path for a uint32 exists only where the
   program has the realm's arrays; otherwise the radix formatter divides floating-point numbers per digit.
2. **One rope per piece.** A text longer than 64 code units becomes a rope: one node per `+=`, which also keeps the
   piece alive. The first read then walks all nodes and calls `array.copy` for each, which engines answer with a call
   that costs more than copying a few characters.
3. **A string per `+`.** `"word" + i + ";"` makes two strings. The pass that joins them in one call
   (`batchStringConcat`) ran on the ordinary pipeline only.

## Implementation Plan

**Growing tail (`src/runtime/wasmgc/values/string-concat-bodies.ts`).** A new string type `$TailString`, a flat string
with a mutable `used`, is the right part of a rope and has room behind its text. Appending to a rope whose own text
ends at `used` writes the piece there and makes one rope node with the same left part and the same tail. Earlier ropes
stay right without knowing of it: a rope takes from its right part as many code units as its length leaves after its
left part. Only pieces of up to 64 code units go into a tail; a longer one is cheaper to share than to copy. A full tail
is followed by one of twice the room, at most 32,768 code units, and only by one: a second text that goes on from there
starts at 64 again, like one whose rope is not the longest. So a text of n code units built from small pieces is about
log n tails, and no analysis of the program is needed: captured variables, fields and nested loops gain too.

**Reading a rope (`string-flatten-bodies.ts`).** `buildStringCopyTreeDefinition` goes from the end to the front. A
chain down the left parts needs no worklist then. This replaces the walk from the front.

The tail's type (`createTailStringShape`) is reserved with the concatenation (`native-string-output.ts`), so a program
without one does not declare it.

**Short copies (`string-unit-copy.ts`, new).** At most 16 code units are written one by one. Concatenation, the joining
of several strings and the reading of ropes share it.

**Numbers (`string-index-key-body.ts`, `native-number-format.ts`).** The number formatter owns the uint32 path
(`buildIndexTextDefinition`, from the digit loop the realm's index keys use), so it no longer depends on the realm. The
texts of 0 to 1,023 are kept once a program asked for them.

**Several strings (`preparedPresentationPolicy`).** The Prepared path selects the joining of 3 to 8 strings, and the
provider census authenticates its functions: one per number of strings the program joins. Their contracts
(`irStringConcatManyDeclaration`) are declared beside the async family's, which the output requirements read too.

Linear memory keeps plain ropes: its strings have the layout of an outside contract (`quickjs-layout.ts`), in which a
rope's right part is a whole string. It gains the rest.

### Acceptance criteria

- Programs answer as in the JS engine on both backends, including older prefixes that are read after the text grew, two
  texts that grow from the same prefix, and texts longer than a tail.
- `s += "word" + i + ";"` takes at most 60 % of the time it takes on main.
- **Code quality:** one copy helper, one digit loop, no second rope walk, no parameter that lets the realm hand the
  formatter a function; no size-budget grant.

## Result

Best of 9 runs, WasmGC, 4-core cloud machine, 2026-12-25, main `28c6ba0ef8` against this change:

| Program (300 rounds) | before | after |
|---|---|---|
| `"" + i` | 28 ms | 7 ms |
| `"word" + i + ";"`, not kept | 22 ms | 8 ms |
| `s += "word" + i + ";"`, read at the end | 53 ms | 26 ms |
| the same with the text in a module variable | 133 ms | 24 ms |
| an array of texts, `join`, read | 11 ms | 16 to 24 ms |

`join` is slower because the joined text is now copied at once; before, its first read did that.

Small losses, measured by the reviewer: a text of just over 64 code units that is appended to once or twice and never
read takes about 1.6 times as long, since its first tail is allocated; 100,000 pieces in front of a text take 15 ms
instead of 8 to 12, since the walk from the end then needs its worklist.

`tests/issue-9213-shared-string-tails.test.ts` compares 14 programs with the JS engine on both backends, one of them
with 60 random sequences of steps. Outside the repository 2,000 more sequences per backend answer the same.

## Review

A reviewer with fresh context found no wrong text and no trap. Fixed:

- a join of several strings had no declared contract, so the validator of Prepared programs refused it;
- large pieces went into tails of four times their size, and every text that went on from a full tail took 64 KB
  (20,000 kept texts: 5.1 GB; now 68 MB, before this change 66 MB): only pieces up to 64 code units go into a tail, and
  a full tail has one successor;
- the tail's type belonged to all string types; now to the resources of concatenation;
- the copy of a flat string was written twice; the digit loop was emitted twice.

Kept: the realm's small pool of index keys beside the texts of 0 to 1,023, since a key is a string with a hash and a
text need not be.

## Casts of arguments in the ordinary pipeline

The merge queue counted eight more casts of arguments (`check:stack-balance`): the function that joins several texts is no
longer inlined, and each text constant it gets was cast from a flat string to any string. A subtype needs no cast.
`fixCallArgTypesInBody` now asks `isDeclaredRefSubtypeAssignable`, as the stores into locals did: 300 instead of 1,244
casts in the example programs.
