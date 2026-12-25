---
id: 9123
title: "Prepared path: tagged templates with tags of any form"
status: done
completed: 2026-12-25
created: 2026-12-24
updated: 2026-12-25
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [8217, 8385, 8855, 8901, 8955]
---

# #9123 — Tagged templates with tags of any form

## Problem

#8955 gives each tagged template a home for its template object, so one in a function or a loop works. It still refused
a tag that is a computed member (`` a[k]`x` ``), a `super` or private member (`` super.m`x` ``, `` this.#m`x` ``) or a
name under a `with`. A module without top-level code has no initializer to own the homes, so its templates were refused
too.

This issue first carried a second version of the homes, written at the same time as #8955. That one is dropped.

## Implementation Plan

- `arrays/prepared-tagged-template.ts`: the tag is any expression, and its member read is `dynamicMemberRead`, which
  calls of members use. `callTemplateTag` makes the call for it and for the references below.
- `lowering/reference-forms.ts` takes a tagged template beside a call, so tags that are private names, `super` members
  and names under a `with` need no code of their own.
- `prepared-program/startup-prologues.ts`: a startup source without top-level code keeps its initializer when it has
  a tagged template (#8855).

Code quality: one implementation of the call; no list of tag forms; `from-ast.ts` does not grow.

## Result

`tests/issue-9123-tagged-templates.test.ts` compares the forms with Node. No test262 file uses them: 151 files on tagged
templates and `deepEqual` answer as with #8955 alone.

Open, each refused and not answered wrongly:

- texts that `eval` or `Function` runs, whose homes would outlive the text, and a second realm;
- modules that only `import()` loads, which have no homes (#8955);
- a parenthesised optional chain as the tag, `` (o?.m)`x` ``, which an early-error check refuses though it is valid.
  When that is fixed, `lowerPreparedTemplate` must short-circuit the chain as calls do (`optional-chain.ts`).
