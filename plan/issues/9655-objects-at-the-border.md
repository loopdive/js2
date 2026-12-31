---
id: 9655
title: "No box changes an object of another in one memory: share, hand over or copy"
status: done
sprint: current
created: 2026-12-26
updated: 2026-12-31
completed: 2026-12-31
priority: medium
horizon: m
feasibility: medium
reasoning_effort: high
task_type: feature
area: isolation
language_feature: modules
goal: npm-library-support
depends_on: [9505, 9591, 9650]
---

# #9655: objects between the app and a package in one memory

In the merged module a package can change an object that it was only given to read: `describe(order)` sets `order.price`
to 0, and the app sees it. Boxes with a memory each copy every value, which costs about 1.5 µs a call.

Decision of the project lead (2026-12-25): forbid such changes statically, and force a copy or a transfer of ownership.

## Implementation Plan

Target structure:

- `src/ir/analysis/object-flow/box-audit.ts`: a kind of `Audit`. The audit already hears of every store, so no second
  list of what changes an object is needed. It reports changes of objects that no owner makes.
- `src/isolate/merged/`: `crossings.ts` (arguments and results of calls between boxes), `handover.ts` (the maker is done
  with the object), `default-names.ts` (names for default exports), `insert-copies.ts` and `copy.ts` (the sources with copies), `namespaces.ts` (what the analysis does not
  follow), `index.ts` (decides, and checks the result with a second analysis).
- `Audit` gets hooks for what the analysis sees (`seen`, `fresh`, `running`, `iterating`, `reading`, `settle`), and
  nothing changes without an audit.
- Unknown counts as a change: a value without a known origin belongs to all boxes, and a function of the language is
  harmless only if a list says so.

Acceptance:

- A change that no copy or handover covers is an error with file and line.
- The page's merged build keeps the price at 20 without a slower sum.
- One module for each concern, no second list of stores, and no hook that a program without boxes pays for.
- Emitted code of programs that do not use it is byte-identical.

## Result

`tests/issue-9655-objects-at-the-border.test.ts`. The merged build of `/demos/module-sandbox/` holds against
"Change an object it was given", at 1.77 µs warm for 1,000 payments against 2.14 µs before
(`website/public/demos/module-sandbox/index.json`, 2026-12-31).

The analysis on main knows typed arrays as objects since #9765, so an array whose memory a package takes with a view
of its own, and what `yield*` gives, are copied. A buffer or a `DataView` that crosses itself is still refused.

Two reviews with fresh context tried about 1,000 programs. What they found is closed: an object that a box keeps in data
of unknown shape and takes out again by copying, inheriting or iterating; a place that makes objects of different
classes; an iterator that another box advances; the error of a promise that both wait for. Handed-out generator
functions counted as constructors, so what they give was never looked at, also without an audit.

A third review (2026-12-31, about 4,850 programs) found six more ways, all closed: buffers and `DataView`s counted as the
app's; `[,] = o` took values from an iterator unseen; so did `forEach` on an iterator that is not known, and
`Object.groupBy`; `super.buffer` was not looked at; a view of the package's class made the app's memory the package's;
and any object to inherit from counted as a class. With an audit that follows objects, each `new` now makes an object of
its own, so a box may also change its own instances of another box's class. The same programs run after the fixes show
only what the documentation lists as limits.

## Not done

- No option on the command line: `compileIsolated` has none either.
- A copy has no types, so the box that gets it reads it more slowly than the original.
- A callback that goes through a built-in (`list.forEach(describe)`) is an error where it would need a copy.
