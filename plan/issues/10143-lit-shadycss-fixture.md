---
id: 10143
title: Load the pinned ShadyCSS test fixture for Lit
status: done
completed: 2026-12-27
created: 2026-12-27
updated: 2026-12-27
priority: high
sprint: current
feasibility: easy
reasoning_effort: medium
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [3977, 10139]
---

## Reproduction

The Lit 3.3.3 styling apply suite imports @webcomponents/shadycss/apply-shim.min.js
before it registers any tests. The published compatibility report records a
bundle error for that file. The upstream lockfile pins 1.11.2. The project
does not install the package, which is only required by the test fixture.

## Implementation Plan

Add the exact development dependency in package.json and pnpm-lock.yaml.
Exercise real browser resolution in tests/dogfood/lit-upstream-suite.test.ts.
Verify the unmodified upstream file with its native and standalone runners.
Preserve the implementation packages, production conditions, native exclusion
rules, full-suite checks and conformance floor. No synthetic CSS values.

## Additional measured gaps

The pinned run has seven more empty files. Six test development-only
warnings. A separate probe of their published browser development bundles
registered 14 original cases in both engines. One file explicitly tests
TypeScript inference with expected diagnostics. Install lit-html's declared
type dependency. Exercise the original type file via strict TypeScript with
no emit. Report typechecks separately, with zero synthetic Wasm cases.

In tests/dogfood/lit-upstream-suite-pin.json identify these distinct inputs.
In tests/dogfood/lit-upstream-suite.mjs use identical browser development
bundles for the warning files on both sides. Isolate version registries
and issued warnings between runs. Keep direct package resolution for
the production tests. Verify the pinned cases together, require every
selected file to produce evidence, and retain the existing pass floor.

## Verification

A frozen install and all four standard Lit integration tests passed. The
negative control rejects an unused TypeScript expectation (TS2578).
Filtered runs covered all eight previously empty files on 49da0005de.
All six warning suites ran together. They compiled to six validated
standalone modules and passed the same 14 cases in Node and Wasm.
The inference file passed strict TypeScript checking with zero runtime
cases. The styling module compiled and validated, registering all four
cases. All four failed in the native jsdom run and remain excluded from
the Wasm score. No full 58-file rerun or aggregate score is claimed.
