---
id: 8924
title: "The homepage keeps its look and drops outdated and duplicate sections"
status: done
created: 2026-12-24
updated: 2026-12-24
completed: 2026-12-24
priority: medium
feasibility: easy
reasoning_effort: low
task_type: documentation
area: website
goal: developer-experience
sprint: current
horizon: s
es_edition: n/a
related: [8057, 8054, 8910]
origin: "2026-12-24, project lead chose: keep the current look, only shorten the homepage"
---
# #8924 — A shorter homepage in the current look

## Problem

The homepage was 17,711 px tall at 1280 px width. It described the JS-host mode that
left main with #8057 (DOM snippet, generated Web API adapters), said the same
things in the mission, the approach and the FAQ, and showed raw measurement
metadata.

## Implementation Plan

- `website/index.html`: cut the DOM snippet, the compile-and-run snippet (the
  getting-started guide has it), repeated paragraphs and five FAQ entries whose
  content is outdated or stands in another entry. Collapse the feature table with
  its counting note behind one line. Show the date and commit of a measurement;
  the report page keeps the full provenance.
- Move the V8 charts and their sources to
  `website/public/benchmarks/performance.html`, together with their test.
- Remove code and styles whose elements are gone.

## Acceptance criteria

- No text or snippet on the homepage describes the removed mode.
- The feature table still hydrates; the V8 charts work on the performance page.
- The page is slimmer: fewer lines, no new component.

## Result

10,500 px instead of 17,711 px at 1280 px width, seven FAQ entries instead of twelve.

Seven tests fail on main without this change too:
five in `tests/issue-4362-test262-paths-compact.test.ts`, one in
`tests/issue-1778.test.ts` and one in `tests/issue-1764.test.ts`.
