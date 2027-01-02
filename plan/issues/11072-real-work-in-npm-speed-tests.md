---
id: 11072
title: Time the real work of every npm package
status: done
completed: 2027-01-02
created: 2027-01-02
updated: 2027-01-02
priority: high
horizon: m
feasibility: medium
task_type: performance
area: benchmarks
goal: performance
related: [3748, 3751, 8054, 10085, 10244, 11057]
assignee: ttraenkler/claude-npm-real-work
---

# Time the real work of every npm package

The npm page showed React DOM at more than five times V8's speed. Its timed
call read `version` and added the length of a text, about one nanosecond.
Prettier, webpack, Jest, stylelint, Tailwind CSS, Lit and axios did as little,
and most other packages got inputs of a few characters. Such a figure says
nothing about the package.

## Implementation Plan

One rule for all packages: **a speed test is a workload**, one function
`start(api)` that prepares what a program prepares once and answers the timed
function from a text to a finite number.

- `tests/dogfood/workloads/workload.mjs` builds the spec from that function.
  Node runs the function, the driver embeds its source, so the two cannot
  differ. It replaces the pairs of `operation` and `nativeOperation` that were
  kept in step by hand, `defaultImports` and the two bespoke lanes `perfClsx`
  and `perfCookie`.
- `tests/dogfood/workloads/texts.mjs` holds the inputs that packages share:
  70 lines of JavaScript or TypeScript, a page, a document.
- `parts` adds exports of other files or packages: React DOM renders components
  made with React.
- The id of a workload is the hash of its source and inputs. A changed workload
  therefore starts a new line in the chart.
- Node and js2 both measure the production build (`NODE_ENV`), which users ship.
  Until now both measured React's development build.
- `tests/dogfood/npm-compat-setup.mjs` installs any package of the report. The
  generator had that choice in three places.

Left for a second change: Prettier's `format`, stylelint's `lint`, Tailwind's
`compile` and Jest answer promises. A timed batch does not await yet, so they
keep their old call. For the same reason p-limit only starts its tasks, and
webpack creates a compiler but bundles nothing. Lit and styled-components have
no page here: their templates are evaluated, not rendered.

`which`, `isexe` and `find-up` read the disk in Node and files in memory in
js2, as before. They have no option for another file system, so their
descriptions on the page say it.

## Acceptance criteria

- React DOM renders a page of 20 products with components and hooks.
- Every spec but those four, and Acorn, which parses its own bundle, is a workload.
- A test runs each workload in Node: finite results, the same twice, and more
  than 0.3 microseconds for one call, which no empty call takes.
- No batch times what a workload prepares once. The driver does it when it is
  loaded, as Node does.
- No second copy of a timed operation.

## Result

Every run so far answers what Node answers, on all three builds. Speed relative
to V8 (1 is equal), measured 2027-01-02 on main f3532677c with this change, on
four cores that also ran other builds, so read them as orders of magnitude:

| Package | WasmGC | Linear memory | Native |
| --- | --- | --- | --- |
| redux | 0.81 | 0.98 | 1.21 |
| clsx | 0.65 | 0.81 | 1.04 |
| uuid | 0.57 | 0.70 | 0.81 |
| marked | 0.22 | 0.24 | 0.32 |
| react-dom | 0.10 | 0.18 | 0.20 |
| lodash | 0.07 | 0.09 | 0.13 |
| three | 0.04 | 0.03 | 0.06 |

React DOM's old figure was above 5. Native profile training
(`--native-train-seed`, never published) refuses these workloads, because their
three inputs also occur in the measured batch, as it already did for the 50
popular packages.
