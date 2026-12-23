---
id: 8640
title: "The number of a regular expression literal stays in the program that spells it"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
parent: 8374
related: [8374, 8635, 8584]
---

# The number of a regular expression literal stays in the program that spells it

First of the four preparations for the program image (issue 8635).

On the Prepared path a regular expression literal is a call of `__realm_regexp_create` with the literal's number in its
program. That function passes the number to `__regexp_create_matcher`, which has one arm per literal. Both have a fixed key in
the ledger. A consumer linked to an image would therefore find them in the image, and its literal 0 would be the image's
literal 0: another expression, without an error.

## Implementation Plan

Base: `claude/ir-8584-content-keys` (PR 8560). Its keys come from content, so a key can say which table a number belongs to.

- `src/backend/wasmgc/resources/native-regexp-literals.ts`: the key of the matcher function contains pattern and flags of
  the literals in their order.
- `src/backend/wasmgc/resources/native-realm-regexp.ts`: what builds the realm object over a finished matcher becomes a
  function of its own, `__realm_regexp_wrap`, with a fixed key and no number. `create` is the matcher call and the wrap call,
  and its key contains the matcher function's.
- The body that builds the object was written into the module three times: in `create` and twice in `construct`. All three
  call the function now.

The IR does not change: the literal is still a call with one constant, checked by `regexp-literal-support.ts`. A consumer
appends its own `create` and its own matcher function, and shares the rest with the image.

Rejected: passing the word arrays at the site. A matcher also needs flags, counts, both sources and the capture names, and
the IR's check of the literal call would have to know them all.

### Acceptance

- Two programs with different literals share no function that takes a number; two with the same literals in the
  same order share all.
- No verdict changes in a sample of the RegExp files of test262, and a literal in a loop costs at most 10 ns more.
- The object is built in one place. No new module, no size grant.

## Result

2026-12-22, compared with this branch's base (PR 8560 at 65a07b4093, merged with main 7ae81cbb1c):

| Check | Before | After |
|---|---|---|
| 225 files, every 9th of `built-ins/RegExp`, `language/literals/regexp` and four `String.prototype` directories | 125 run to the end | the same 125, no other outcome in any file |
| Bytes of those 125 modules | 19,421,520 | 19,420,767 |
| 300,000 evaluations of a literal, median of 61, two runs | 17.4 and 19.4 ms | 18.7 and 21.8 ms |

The added call costs 4 to 8 ns per evaluated literal. A machine under load gave the absolute times.

## Review

By an agent with fresh context, on 2bbb1291c0: the code is correct and the quality goal is met. Its findings:

| Finding | Answer |
|---|---|
| The test passed if the pattern was missing in the key, and did not check the order | Fixed: five tables that differ in flags, pattern, number and order |
| The number is still in the name of a literal's globals, while their key is content | Names are not compared with an image; rule added to the plan of issue 8635. Without the number, two globals of one program would share a name in the text output. |
| Wording of two criteria, status, one comment, two similar names in `constructBody` | Fixed |
| `reserveNativeRealmRegExpResources` takes two inputs from one owner | Kept: it needs only these two, and the recipe names both |
