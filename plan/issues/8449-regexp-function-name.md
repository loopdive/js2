---
id: 8449
title: "Distinguish function names from detached built-in method reads"
status: done
completed: 2026-12-22
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7354, 7369, 8294]
assignee: "ttraenkler/codex"
---

# Distinguish function names from detached built-in method reads

On 999d89326807 the direct and global RegExp test cases in the #7369
suite both refuse strict Prepared emission. Both declare a function named
`test`. Since #8369 the realm can reserve detached RegExp methods, so a
spelling shared by a binding and a method needs a source-level control.

## Implementation Plan

- Compare otherwise identical direct RegExp calls in functions named
  `test`, `exec` and an unrelated name. Check real detached reads separately.
- In `src/ir/objects/source-plain-objects.ts`, distinguish bindings from
  reads in the existing source walk. Use one family filter for both, and
  reuse `computedReadKey` from `src/ir/realm/realm-member-writes.ts` for
  element accesses and computed destructuring keys.
- Correctness requires both unchanged #7369 cases to compile without imports
  and return 42. A detached method must still be reserved, including when
  its spelling matches the enclosing function. Preserve #8294's receiver checks.
- Quality requires a single syntax-based decision at the source survey.
  Keep the backend, built-in catalogs and fallback policy unchanged.

## Review and verification

The original analysis counted the declaration as a detached method. The
first revision dropped that spelling unconditionally. Review found that
`function test() {}` followed by `var k = "te", f = re[k + "st"]` then
lost a working dispatch target. The final survey reserves such names for
computed reads, reflection and `with`, independent of source order. It
keeps the existing conservative coverage of indirect names. Discovering
computed methods that have no matching spelling is a separate problem.

The #7354 suite checks both the survey and a computed call against Node.
Its two exact object expectations now share the current field set.
The #7369 and #8294 suites run unchanged. No local Test262 run.
