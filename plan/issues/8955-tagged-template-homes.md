---
id: 8955
title: "Tagged templates in functions and loops: one template object per site"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: high
feasibility: medium
reasoning_effort: high
task_type: implementation
area: ir
language_feature: tagged-template
goal: npm-library-support
sprint: current
horizon: s
es_edition: ES2015
related: [7372, 8093, 8217, 8906]
assignee: "ttraenkler/npm-corpus"
origin: "#8906's cause table"
loc-budget-allow:
  # 2026-12-24: the resolver's `templateHome` hook and its read at the existing dispatch.
  - src/ir/from-ast.ts
---

# #8955 — Tagged templates anywhere

## Problem

#8217 lowers a tagged template only where it runs once, as a top-level statement of a script. Everywhere else the
compiler refuses the function: `String.raw` in ansi-regex, string-width, wrap-ansi and js-yaml, `` html`…` `` in any
function. A site that runs again must answer the same object (GetTemplateObject, §13.2.8.4), so it needs a place to
keep it.

## Implementation Plan

- **One home per site**, a module global of the dynamic value, made as the homes of Annex B block functions (#7372) and
  `*default*` (#8093) are: a startup binding of kind `template` and `moduleInitDynamicHome`. New file
  `src/ir/arrays/template-homes.ts`: the sites, their bindings (after all others) and their homes.
- **Filled where the site first runs** (`prepared-tagged-template.ts`): the global is null until then. #8217's rule for
  sites that run once goes: one mechanism.
- **Every tag** but a `super` member, a private member and an element access (`` o[k]`…` ``).
- `String.raw` gets no treatment of its own; the realm's function runs.

Acceptance: `tests/issue-8955-tagged-template-homes.test.ts` agrees with Node; no test262 row on templates or
`String.raw` is lost.

- **One reader of a template's texts**, `src/shared/template-texts.ts`: the two code generators each had their own.

Quality: no second home mechanism, no second path for a site that runs once.

## Result

test262, IR path, standalone, 114 files (`expressions/tagged-template`, `expressions/template-literal`,
`built-ins/String/raw`), 2026-12-24, both on main `6967dfb9a`: 105 pass, was 96; none lost. Of the nine others five are
templates in `eval` or `new Function` text, three are octal escapes TypeScript does not report, one needs the global
object of another realm.

npm corpus: ansi-regex and strip-ansi have every call right. string-width and wrap-ansi now stop at `Intl.Segmenter`,
js-yaml at `Error.captureStackTrace`.

All 134 packages on main `6967dfb9a` and newer: 83 have every call right (81 before), 171 of 264 calls (167), none lost.

Not covered, refused as before: a template in the text of `eval` or `Function`, where each evaluation is a new site; one
in a module without top-level code, which has no init to own the home; a tag that is an element access, a private
member or a `super` member.
