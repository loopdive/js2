---
id: 7690
title: "Prepared path: member update and compound assignment used as a value"
status: done
sprint: current
created: 2026-12-02
updated: 2026-12-03
completed: 2026-12-03
assignee: ttraenkler/L7690
priority: high
horizon: s
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
goal: ir-full-coverage
related: [7684, 7354]
---

# #7690 — Prepared path: member update and compound assignment used as a value

## Problem (measured)

On the Prepared whole-program path a member update or compound assignment lowers only as a whole expression
statement (`o.x++;`, `o.x += v;`, #7354 O7). Anywhere else the function body becomes a run-time abort (the function
compiles, but calling it throws).

Measured 2026-12-02 on origin/main `d93a7ae7`, through `src/test262/test262-prepared-entry.ts`
(`target: "standalone"`, `prepared-program-required`), one minimal script per shape, reading
`requiredPreparedAbortBodies`:

| Shape | Abort detail (`body-shape-rejected`) |
| --- | --- |
| `f(++this.pos)`, `var x = ++o.pos` | `value-position prefix update` |
| `f(this.pos++)`, `var x = o.pos--`, `o[k]++` as a value | `unsupported expression kind PostfixUnaryExpression` |
| `for (;; this.pos++)`, `(o.pos++, o.pos)` | same as above: a `for` update clause and a comma operand are lowered as values |
| `for (;; ++this.pos)` | `value-position prefix update` |
| `f(this.pos += 2)`, `var x = (o.s += "b")`, `(o[k] -= 3)` | `binary operator '+=' is capability-deferred` |

Already working, not this issue's: the same forms on an identifier (`var y = (x += "s")`, `out += dyn` on a local),
and every statement-position member form.

Acorn 8.16.0 (`dist/acorn.mjs`, script form) hits these in 7 function bodies of the lead's census (origin/main
`e773924b8e` + #7686, 2026-12-02): lines 5490 (`this.pos += 2` as an argument), 5506 (`this.pos += startSkip` as an
argument), 5943, 5958, 6085, 6162 (`++this.pos` as a value), 6058 (`this.pos++` as a `for` update). A text count of
the file finds 48 prefix and 3 postfix member updates and 15 member compound assignments in total; how many of
those are in value position beyond the 7 census bodies is not measured (the compile stops at each body's first
refusal).

## Implementation Plan

### Target structure

All of it stays in `src/ir/from-ast.ts`, next to the statement-position lowering it extends. No new module, no new
resolver capability, no new IR instruction.

- **One read-modify-write for a dynamic member**: `lowerDynamicMemberCompound` already does receiver once, key once,
  one `dyn.member_get`, the step (`dynamicIncrement` for `++`/`--`, `dynamicCompoundStep` for `op=`), one
  `dyn.member_set`. It discards the step's values and returns a boolean. Change it to return the step's values
  (the existing `UpdatedValues`: `old` = ToNumeric of the old value for an update, `updated` = the new value / the
  operator's result) or `undefined` when the receiver is no dynamic member. Nothing else computes these.
- **The two member dispatchers return what the helper returns**: `lowerPropertyCompound` and `lowerElementCompound`
  return `UpdatedValues` instead of `void` (their typed arms already hold the old and the new value). Statement
  position ignores the result, exactly as `lowerIncrementDecrement`'s callers do today.
- **Value position reuses them**:
  - `lowerValueUpdate` (`++`/`--` as a value, today identifiers only) accepts a property or element operand and picks
    `updated` (prefix) or `old` (postfix) with the i32-to-f64 conversion it already has.
  - `lowerBinary`'s compound arm (today identifiers only) accepts a property or element target and returns
    `updated`.
  - Both stay gated on `functionObjects.onPreparedDynamicLane(cx.resolver)`, like `lowerValueUpdate` today: the
    ordinary pipeline's selector never claims these and its bytes must not move.
- **Refusals that stay**: an optional chain (`o?.x += v`), a TypedArray view, `**=`, the logical assignments
  (`&&=`, `||=`, `??=`), BigInt operands (`refuseBigIntDynamicOperand`), and a typed receiver the statement form
  refuses. They keep their existing refusal text and code; none is claimed and then withdrawn.
- **`for` update clause and comma operand**: they reach the value lowering through `lowerExpr`, so they work once
  value position does. `lowerForUpdateExpr` repeats the identifier arms of `lowerStatementMutation`; fold it into
  `lowerStatementMutation` in this PR only if `check:prepared-bytes` and the ordinary byte corpus stay identical,
  otherwise leave it and file the cleanup.

### What it reuses, what duplicate it avoids

Reuses `dynamicMember` (receiver and key once), `dynamicIncrement`, `dynamicCompoundStep`,
`lowerDynamicBinaryValues` (the full `+`: ToPrimitive, concat or add), `UpdatedValues`, and the value selection in
`lowerValueUpdate`. It adds no second read-modify-write and no per-operator arm: prefix, postfix and the 11 compound
operators go through the one helper, and statement and value position differ only in whether the returned values
are read.

### Semantics to hold (ES2025 §13.4.2-13.4.5, §13.15.2)

- Receiver expression and computed key evaluated once, before the RHS; the old value read before the RHS.
- `++`/`--`: ToNumeric(old) ± 1, never the dynamic `+` (`"1"` becomes 2). Postfix yields ToNumeric(old), not the raw
  old value (`var x = o.s++` with `o.s = "5"` gives the number 5).
- `op=`: the result of the operator is the expression's value; for `+=` that is a string when either side is one.
- One `[[Get]]` and one `[[Set]]`; a getter/setter pair runs once each. The strict/sloppy failure rule of the plain
  member write is unchanged.

### Tests

`tests/issue-7690-member-update-value.test.ts`, with `tests/helpers/prepared-node-agreement.ts` (`agreesWithNode`:
node computes the answer, the Prepared program must return on it and throw on a wrong one; sub-checks batched per
program because a realm compile is slow):

- every shape of the table above, on `this`, on a parameter, on a script-var object, with a named and a computed key;
- prefix vs postfix value, on a number and on a numeric string; `-=`, `+=` number and string, as an argument, in a
  `var` initialiser, in a condition, as a `for` update, as a comma operand;
- evaluation counts: receiver call once, key expression once, getter once and setter once;
- the retained refusals still refuse by name (`**=`, `&&=`; an optional-chain target is a syntax error, so it has
  no program);
- the ordinary pipeline is unchanged for one of the shapes (same result as before).

### Acceptance criteria

1. The 13 minimal scripts of the Problem table compile with zero abort bodies and agree with node.
2. Acorn (script form, the lead's probe) no longer reports the three details of the table at lines 5490, 5506,
   5943, 5958, 6058, 6085, 6162 (a body may then stop at a later, different wall; report which).
3. `npm run -s check:prepared-bytes` identical to base; `scripts/byte-diff-corpus.mts --corpus sample` identical
   to a base checkout (ordinary pipeline and gc).
4. Existing tests `tests/issue-7354-o7-compound-member.test.ts`, `tests/issue-7354-l0b-expressions.test.ts`,
   `tests/issue-7354-l0b-statements.test.ts` pass unchanged, except an expectation whose refusal correctly moved
   (named in the PR).
5. **Code quality**: one read-modify-write helper for a dynamic member, used by statement and value position and by
   all operators; no new function over the func budget and `lowerBinary` (at its budget, 341 lines) does not grow;
   `from-ast.ts` net growth small enough to justify in one dated `loc-budget-allow` line; no `any`, no defensive
   branch for a case the callers exclude; comments say why, not what.

## Implementation notes

- One read-modify-write: `lowerDynamicMemberCompound` returns the step's `UpdatedValues` (`undefined` off the
  `dynamicCompoundMemberWrites` lane, a check both call sites repeated before).
- `lowerPropertyCompound` / `lowerElementCompound` return `UpdatedValues` in source Number space (the typed property
  arm returns the step's operands, not an int32/uint32 field's stored form); `lowerMemberCompound` picks one by
  target kind.
- One dispatch per form, shared by statement and value position: `lowerUpdateTarget` (`++`/`--` of an identifier or
  a member) and `lowerCompoundTarget` (`op=`). `lowerStatementMutation` tests their result; `lowerValueUpdate` and
  `lowerCompoundAssignmentValue` add the Prepared-lane gate and read the value. `lowerBinary` does not grow.
- `lowerForUpdateExpr` keeps its comma arm and otherwise calls `lowerStatementMutation`, deleting its copy of the
  identifier arms; a member mutation in a `for` update now lowers as a statement.
- `o.x **= v` as a value now refuses with the statement form's text (`dynamic compound **= of … has no carrier`)
  instead of `binary operator '**=' is capability-deferred`; the logical assignments keep the latter.
- Not this issue's, seen in review: a computed key that is an object has its `toString` run by both the
  `dyn.member_get` and the `dyn.member_set` of one compound (#7354 O7 behaviour, statement position included).

## Result (measured 2026-12-03, head of this branch on origin/main `67bd1bc0`)

- The 11 minimal shapes: abort bodies before 1 each, after 0.
- Acorn 8.16.0, the 7 census bodies compiled one at a time with stubs for their callees (`.tmp` probe, base
  `67bd1bc0` vs head): all 7 lose this issue's detail. 4 compile with no abort body (lines 5506, 5943, 6058, 6162);
  3 stop at another lane's wall: 5490 `assignment to "nextBreak" (dynamic<tag:1>) got dynamic<tag:3>` and 5958
  `assignment to "chunkStart" (f64) got dynamic` (#7687), 6085 `RegExp literal has no provider` (#7689). The whole
  file cannot be re-counted here: its compile stops at the first refusal (a RegExp literal in module init).
- `scripts/prepared-byte-identity.mts`: 804 programs, base and head outputs identical (750 bytes, 53 refused,
  1 threw).
- `scripts/byte-diff-corpus.mts --corpus sample`: IDENTICAL, 0 of 2731 rows differ (2226 identical binaries).
- `tests/issue-7690-member-update-value.test.ts` 9/9; `issue-7354-o7-compound-member` 16/16 and
  `issue-7354-l0b-expressions` 6/6 unchanged. `issue-7354-l0b-statements` has one failure ("ends at the run-time
  abort where the callee reads the arguments…") that fails the same way on base `d93a7ae7`.
- `src/ir/from-ast.ts` net -6 lines; no budget grant.
- Adversarial review: verdict "not met" on first pass (dispatch duplicated four times, stale headers, typed
  property arm returning a slot's stored form). All three fixed; no correctness bug found.
