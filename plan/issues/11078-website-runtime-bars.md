---
id: 11078
title: "Website: the bars show speed or runtime, and runtime is startup, init, cold and warm"
status: done
sprint: current
created: 2027-01-02
updated: 2027-01-02
completed: 2027-01-02
priority: high
horizon: m
feasibility: medium
reasoning_effort: medium
task_type: feature
area: website
goal: npm-library-support
related: [11024, 11021, 9435, 11073, 11075]
---

# #11078: runtime bars

## Problem

The project lead on 2027-01-02: "Make a global switch between speed and runtime for the bars", and "When showing runtime
Show startup, init, cold and warm separately in the extended bars summing up to the total". Every series published one
figure for the whole first run.

## Implementation Plan

Measurement, the same three steps for every series (`ColdSteps` in `benchmarks/cold/measure.mjs`, the timer for all Node.js processes in `benchmarks/cold/steps.mjs`):

- `startup` loads the program (V8 reads the script or the module), `init` runs its top-level code, `cold` is the first call.
  Starting Node.js or Wasmtime is not counted, as before. A native program is loaded by the system before its clock runs, and
  the edge-server case keeps its machine code, so their `startup` is 0.
- `medianRun` keeps the run with the median time as a whole. Medians of each step would not add up to it.
- Used by Octane, the npm packages, the small programs, the eval programs, Acorn and the programs in Wasmtime. Acorn runs as
  one classic script, like the JavaScript of the other series; `import()` cannot be timed in steps.

Website:

- `t262-view-state.js`: `siteChoice`, one rule for a choice that holds on every page (menu, address, memory). The target
  becomes its first use, `bars` its second. `site-nav.js` has a control for each.
- `benchmark-runtime-bar.js`: the steps one after another on a linear scale per program, V8's first run and total as lines.
- `benchmark-chart.js`: both ways to draw bars behind one interface, used by `benchmark-rows.js` and `benchmark-speeds.js`.
- `speedsFrom` keeps the times behind the speeds, so every series has them, the npm page too.
- A file from before this change, and the Python programs, have the first run as one step of its own color that says so.
- "Optimizer on and off" stays a speed: its two runs are not steps of one.

Acceptance criteria:

- [x] One switch in the menu changes all bars of the website, and the choice is kept.
- [x] The steps add up to the whole time, and the labels say that lower is better.
- [x] Nothing is shown as measured that was not.
- [x] Quality: one definition of the steps, one way to choose for the whole website.

## Verification

`tests/issue-11078-runtime-bars.test.ts`, `tests/issue-9435.test.ts` and the existing tests of the benchmarks and the
components. The Wasmtime generator ran completely here, and each of Acorn's hosts once. Looked at in Chromium at 1300 and
390 px. The split shows on the website after the next refresh of the benchmarks.
