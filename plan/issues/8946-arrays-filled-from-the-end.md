---
id: 8946
title: "An array that is filled from its end, or in any order, becomes dense"
status: done
sprint: current
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
assignee: ttraenkler/claude-octane
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: performance
area: runtime
language_feature: arrays
goal: performance
related: [8536, 8552, 8883]
---

# #8946 — An array that is filled from its end becomes dense

## Problem

A realm array keeps its elements in a sequence only while its indices run from 0 (#8536). The first element behind the end of
the sequence moved all of them into the object's hash table for good. `while (--i >= 0) r[i] = 0` does that with its first
write, and Octane's crypto makes most of its big integers this way. In a profile of crypto on main 685d94bc61 (2026-12-24) the
reads and writes of elements in the table took about 60 % of the time (`js.object.get` 20 %, `js.object.set` 12 %,
`__member_get` 9 %, `array-define` 8 %, `__ordinary_object_data_body` 7 %), more than the arithmetic of `am3` (27 %).

## Implementation Plan

A third state between the dense array and the one in the table: **filling**.

- `elements` is null and `size` is 0, so every operation that asks for a dense array goes the ordinary way, unchanged.
- A new field `filling` holds the sequence, as long as the array. A null in it is a hole. JavaScript's null has the same
  representation, so an array that holds one is not filled.
- A new field `holes` counts the holes. With the last one gone the sequence becomes `elements` again.

| Module | Change |
|---|---|
| `runtime/wasmgc/values/filling-array-bodies.ts` (new) | the write that begins and goes on to fill an array, in neutral operations |
| `dense-array-bodies.ts` | the two fields; `expose` and the search for an own entry know both sequences |
| `index-operation-bodies.ts` | a read and a write at an index ask a filling array after a dense one |
| `realm-array-bodies.ts` | a define exposes at one place each instead of inside the arm for dense arrays, which a filling one never enters |
| `builtin-function-property-bodies.ts` | the list of own keys exposes a filling array first |

Only an array of at most 1,024 elements is filled: a single element of a longer one would take the room of all.

**Acceptance:** node's answers whatever happens to the array between two writes; the random programs of #8536 with two more
actions; dense arrays pay nothing; one module knows the state, and `expose` stays the only way into the table.

## Result

CPU time per run of Octane crypto (2026-12-24, Node 22.24, the 4-core box under a load of 28 to 50, builds alternating): main
685d94bc61 206.6 ms at best (median 241.9), this change 119.1 ms (median 120.5). V8 runs the source in 3.5 ms. In the profile
the table is gone; what is left is `am3` with 60 %. The module grows from 436,431 to 437,016 bytes.

Every program that makes an array changes: the array has two more fields, and the functions above are longer. Programs without
arrays keep their bytes.

The first version read the length of an array in the table as a small integer and trapped at `a[4294967294] = 1; a[1] = 1`; the
tests of #8536 found it.

Not covered: an array longer than 1,024 elements, one that holds null, `push` on an array with holes, and a loop that asks for
keys by text in between. They go to the table as before.
