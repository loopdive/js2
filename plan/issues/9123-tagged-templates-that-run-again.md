---
id: 9123
title: "Prepared path: tagged templates in functions and loops, and tags of any form"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: medium
feasibility: medium
reasoning_effort: medium
task_type: feature
area: ir
es_edition: ES2015
goal: ir-full-coverage
sprint: current
related: [8217, 7372, 8385, 8901]
---

# #9123 — Tagged templates that run again

## Problem

A tagged template hands its tag the same frozen array of strings each time it runs (§13.2.8.4 GetTemplateObject).
Libraries such as `lit` use that array as a cache key. The Prepared path had no place to keep it, so it compiled a
tagged template only as a statement of a script, which runs once. Every one in a function or a loop was refused, and so
was a tag other than a name, a function expression, a call or `a.b`: `` a[k]`x` ``, ``f`x``y` ``, ``super.m`x` ``,
``this.#m`x` ``.

## Implementation Plan

- `arrays/template-object-homes.ts` (new) says which templates may run again and gives each a home: a global of the
  source's module-init, null until the first evaluation. It is planned as the homes of declaration values (#7354 F1b)
  and block functions (#7372) are: a startup binding, of the new kind `template-object`, then `moduleInitDynamicHome`.
- `arrays/prepared-tagged-template.ts` reads the home, and makes and stores the object where it is null. The tag is any
  expression. Its member read is `dynamicMemberRead`, which calls of members use, not a copy of it.
- `lowering/reference-forms.ts` takes a tagged template beside a call, so the tags that are private names, `super`
  members and names under a `with` need no code of their own.

Code quality: one implementation of the call, one test of whether a template may run again, `from-ast.ts` does not grow.

A source without top-level code owns an initializer when it has such a home (`startup-prologues.ts`, #8855).

## Result

Of 228 test262 files that use tagged templates or the harness's `deepEqual`, 32 more pass and none is lost. Open: template
objects of texts that `eval` or `Function` runs, whose homes would outlive the text, and of a second realm.
