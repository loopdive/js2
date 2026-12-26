---
id: 9392
title: "A text built character by character copies itself for each of its first 64 characters"
status: done
created: 2026-12-25
completed: 2026-12-25
priority: high
feasibility: medium
reasoning_effort: low
task_type: performance
area: runtime
language_feature: string-concatenation
goal: performance
related: [9213, 9153]
---
# #9392 — Short texts get room for the next piece

## Problem

#9213 lets a long text grow in a tail with room. Below 64 code units every `+=` still copies the whole text. Words,
numbers and names of a scanner are built that way: 40 single characters take 4.5 times as long as in V8 (Prepared path,
WasmGC, main 52fd9a9e85, 2026-12-25).

## Implementation Plan

`src/runtime/wasmgc/values/string-concat-bodies.ts`, in the arm for results below 64 code units:

- A new type `$RoomyString` (`createRoomyStringShape`) is a hashed string and nothing more: same fields, and every
  reader takes it as the hashed string it is a subtype of. Its type alone says that the last code unit of its data holds
  the used length.
- `a + b` with a roomy `a` that ends at the used length, and room for `b`: the piece is written behind it, and a new
  header with the longer length shares the data. Earlier texts keep their own length, so they do not see it.
- Otherwise, if `b` is less than a quarter of `a`: a copy with room for 8 more code units. A larger `b` gives an exact
  copy as before, since most texts of two parts end there.

Longer texts keep the tail of #9213. Linear memory keeps its strings' outside layout (`quickjs-layout.ts`) and gets
neither.

Reused: `copyFlat`, `wrapNativeWtf16String`. Folded together: the copy of both operands serves the exact and the roomy
result (`copyBoth`), and the test with a cast in its arm (`whenIs`) serves ropes, tails and roomy texts.

### Acceptance criteria

- Answers as in the JS engine on both backends for texts read, cut, compared, used as keys or appended to again after a
  later text has gone on from them.
- 40 single characters take at most 70 % of the time on main.
- No loss for keys (a built text keeps its hash), for `split` of a built text (its memo stays) and for texts of 64 code
  units or more; a kept text costs at most 16 bytes more.
- **Code quality:** one copy of both operands, no second test-and-cast helper, no field that readers must know; no
  size-budget grant.

## Result

Best of 15 rounds in alternation, 4-core cloud machine, 2026-12-25, main 52fd9a9e85 against this change:

| Program | before | after |
|---|---|---|
| a text of 40 single characters | 4.9 ms | 2.9 ms |
| appends to texts of all lengths | 2.9 ms | 2.2 ms |
| single characters and long pieces mixed | 13.9 ms | 11.4 ms |
| words of a sentence, one character at a time | 5.4 ms | 5.1 ms |
| 100,000 kept texts of 20 single characters | 142 ms, 13.9 MB | 128 ms, 14.7 MB |
| 2,000 pieces, `split`, `join` | 10.3 ms | 10.0 ms |
| 100,000 names with one digit behind them, not kept | 5.0 ms | 6.2 ms |

The last row is the price: a piece that stays the only one brings room that nothing uses, 16 bytes and about 12 ns.
Used as a key, the text costs the same as before.

`tests/issue-9213-shared-string-tails.test.ts` covers the texts, now with short ones, forks at every length, and texts
that are searched and used as keys while they grow.

## Review

A first version let texts of any length grow this way instead of the tail. A reviewer with fresh context found no wrong
text in it, but measured keys that lost their hash (up to 30 times slower), pieces of 11 to 24 characters at half the
speed, and texts that lost the memo of `split`. With a hash, each append to a long text was slower than on main, since it
made two objects instead of one. So long texts keep the tail, and only short ones changed.

A second review of this version found no wrong text (900 random programs per backend against Node) and the speed and
memory above. Fixed after it: the cost of a single piece was missing in the table, the room is a number instead of
instructions, a test splits a text while it grows. Kept: linear memory declares the type without using it, as it does
for the tail.
