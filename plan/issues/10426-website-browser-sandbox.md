---
id: 10426
title: "Website: say that programs run in the browser, with a sandbox for modules"
status: done
sprint: current
created: 2026-12-28
updated: 2026-12-28
completed: 2026-12-28
priority: high
horizon: s
feasibility: easy
reasoning_effort: low
task_type: docs
area: website
goal: npm-library-support
related: [9505, 9909, 10327]
---

# #10426: browser and module sandbox on the homepage

The homepage mentions the browser only in passing. The project lead asked for an explanation that js2 also runs there
and gives modules a sandbox.

## Implementation Plan

1. A section `#browser-sandbox` in `website/index.html` after the mission, in the two-column form of `#ocap`: what runs in
   the browser, what a module of its own changes, and a table of attacks with and without it. It claims only what the
   module sandbox page (#9505) shows for separate modules, and states what is not prevented.
2. Reuse: the table style of the workerd section becomes `.compare-table` for both sections.
3. The mission's sandbox card and the footer link to the section.

Acceptance: each row of the table matches what the live demo reports; no horizontal overflow on a phone; no second
table style.

## Result

Checked on 2026-12-28 in Chromium. The live page `/demos/module-sandbox/` reports the first three attacks as held for
separate modules, and the wrong result and the endless loop as not prevented.

At 1,440, 1,100 and 390 pixels wide nothing overflows, and the workerd table looks as before. Of the seven test files
that read the homepage, six pass; `tests/issue-1764.test.ts` fails the same way on main without this change.
