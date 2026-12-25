---
id: 9408
title: "Prepared path: a sum with `Number(x)` in it counts as a dynamic value"
status: done
created: 2026-12-25
updated: 2026-12-25
completed: 2026-12-25
priority: medium
horizon: s
feasibility: easy
task_type: bugfix
area: ir
language_feature: number-conversion
goal: npm-library-support
sprint: current
parent: 7354
related: [8856, 8668, 8378]
---

# `r = r * 60 + Number(x)`

```js
function seconds(text) {
  let r = 0;
  for (const part of text.split(":")) r = r * 60 + Number(part);
  return r;
}
seconds("1:30"); // node: 90, standalone: ends the program by name
```

"a dynamic value flows into number without a conversion (BinaryExpression)". js-yaml reads its numbers this way.
`r = Number(part)` and `r += Number(part)` work, and so does the sum with `+part`.

`source-dynamic-provenance.ts` knew that `Number(v)`, `String(v)` and `parseInt(v)` answer a typed value only for the
question "in-function" (#8856, `callsDispatcher`). For "may-carry", which the flow rule asks, a conversion was a call
nobody models.

## Implementation Plan

In `src/ir/dynamic/source-dynamic-provenance.ts` a realm conversion joins the calls of `Math` in the one test for "a
value from-ast lowers to a typed one whatever it reads" (`answersNumber`, now `answersTyped`), which both questions ask.
The separate case in `callsDispatcher` goes, since no conversion reaches it any more.

`storeRetypes` (`src/ir/modules/heterogeneous-module-bindings.ts`) learns that a sum is no Boolean: the checker gives
`true + Boolean(x)` no type, so `let r = true; r = r + Boolean(x)` kept a Boolean's slot. In a program with BigInts only
the "dynamic" conversion had hidden that; without them it aborted before too.

Acceptance: the answers of Node for sums with every conversion, also beside a dynamic value and with names the program
declares itself; the variable stays typed; no rule for one operator or one conversion.

## Result

2026-12-25, on main db5b051cd4.

- `tests/issue-9408-conversion-in-sum.test.ts` compares 24 stores over 12 values each with Node, with and without BigInts
  in the program.
- 803 of the 805 rows of `scripts/prepared-byte-identity.mts` equal main. The other two return `parseInt(v)` and
  `String(v)` from a function, whose result is typed now.
- A fresh-context review found the Boolean variables.
