---
id: 8797
title: "Prepared path: a binary search is refused, because a read by an unknown key keeps Math.floor from being a number"
status: ready
created: 2026-12-23
updated: 2026-12-23
priority: high
horizon: s
complexity: M
feasibility: medium
reasoning_effort: high
task_type: bugfix
area: ir
language_feature: math
goal: ir-full-coverage
sprint: Backlog
related: [7350, 7628, 8668]
# Not on main yet, so not in `related`: 8696 (a Math result is a number), whose review found it, and 8624 (string methods
# without a check per call), whose branch answers half of the question.
---

# #8797 — `mid = Math.floor((lo + hi) / 2)` beside `a[mid]`

## Problem

```js
function find(a, x) {
  let lo = 0, hi = a.length - 1;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (a[mid] === x) return mid;
    if (a[mid] < x) lo = mid + 1; else hi = mid - 1;
  }
  return -1;
}
```

On main 295ffe8b08 (2026-12-23, `standalone`, the runner's options) the function gets no body: `assignment to "lo" (f64) got
dynamic in find`. With `(lo + hi) >> 1` it works.

| Program | Main |
| --- | --- |
| the search, with `const mid`, with `let mid = 0; mid = …`, and as a lower bound | refused |
| `i = Math.floor(v); return a[i];` | `assignment to "i" (f64) got dynamic` |
| `function g(a, k) { return a[k]; }` anywhere, and `i = Math.floor(v)` in another function | the same |
| `function g(a, k) { a[k] = 1; }` anywhere, and the same | the same |
| `for (let k = 0; k < a.length; k++) s += a[k]; i = Math.floor(v);` | works |

## Cause

`Math.floor` is a number only where the program can not have replaced it (`foldsBuiltinMember`,
`src/ir/realm/builtin-global-binding.ts`). A replacement needs a write under that name, or a call of a function that writes keys,
like `Object.defineProperty`. `memberWrites` (`src/ir/realm/realm-member-writes.ts`) counts a read by key as a mention of every such
function its key may name: `Object["define" + p]`. The values of `mid` are not known (`keyValues`), so `a[mid]` counts as a
possible read of `defineProperty`, every member as written, and `Math.floor(…)` as the dynamic value. A loop counter has known values,
which is why the last row works.

A number names no such function. The branch of #8624 asks exactly that of a computed read (`isNumber` in
`src/ir/realm/pristine-prototypes.ts`, answered by `isTypedNumber` of the provenance). `foldsBuiltinMember` does not ask it.

## Implementation Plan

- `foldsBuiltinMember` takes the same question: a read by a key that is a number writes nothing. One answer for both, in
  `memberWrites`, instead of the check in `pristine-prototypes.ts` beside it.
- **The question asks itself.** Whether `mid` is a number depends on whether `Math.floor` is the built-in, and that on whether
  `a[mid]` is harmless. The assumption "it is" holds: before the first replacement every call of `Math.floor` gave a number, so no
  read by such a key can have handed out the function that makes the first replacement. So the answer is computed with
  `Math` calls taken as numbers, and dropped if a real write is found. The memo of the provenance must not keep an answer given
  under the assumption when it turns out wrong.
- A **write** by an unknown key (`a[k] = 1`) stays a possible write of `floor` unless the key is a number: `"0"` … never names a
  method, so the same question answers it.
- `function g(a, k) { return a[k]; }` with an untyped `k` stays as it is: `k` may be a string. A later step can ask the callers.

Not tried yet. After #8624 has landed, since it brings `isTypedNumber`.

### Acceptance

- The rows of the table with a number as key agree with Node, and the search over 1,000 elements too.
- Programs that do replace `Math.floor` keep their answer: `Math.floor = …`, `Math["fl" + "oor"] = …`,
  `var d = Object[k]; d(Math, "floor", …)` with a string `k`, and a replacement whose key came out of a `Math` call.
- `scripts/prepared-byte-identity.mts`: a changed row has a read by key and a call of a built-in.
- Compile time of `foldsBuiltinMember` over Acorn is measured.
- Quality: one question for reads by key, no list of allowed key shapes.
