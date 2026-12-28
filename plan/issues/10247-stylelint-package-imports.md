---
id: 10247
title: Keep Stylelint's dynamic imports inside its installed package in npm compatibility runs
status: done
completed: 2026-12-28
created: 2026-12-28
sprint: current
priority: high
reasoning_effort: medium
feasibility: medium
task_type: bugfix
area: benchmarks
goal: npm-library-support
related: [9089, 10029, 10119]
---

## Reproduction

Stylelint 17.14.1 uses computed imports for rules and plugins. The published
npm report on b2c03c1bcc shows a 900 second timeout for the package entry
and refuses both performance drivers when the rule loader tries to expose
an export without a Prepared home.

On Node 25.9.0 the dynamic benchmark reproduced the refusal after 78.1
seconds. Its 460 files include the typed benchmark entry, which cannot
supply JavaScript exports for a namespace object. The extracted copy of
Stylelint lets its computed imports name the entire graph, including that
entry. The installed copy keeps its 74 files in a separate package.
The 444-file project probe loses this distinction even for an installed
entry because it takes the entry's own directory as the graph root.

Only one edge imports TypeScript, the optional peer of cosmiconfig 9.0.2.
Its loader for TypeScript configuration files pulled our project's own
compiler dependency into Stylelint. The rewritten TypeScript module alone
accounts for 9,132,049 of 11,578,818 source characters.

## Implementation Plan

- Compare the extracted and installed graphs of the same pinned package.
  Check which files computed imports can name, including the typed driver.
- In `src/project-resolution.ts`, share the outermost node_modules rule with
  `scripts/lib/resolved-program.mjs` so both compilers preserve package
  identity. Keep application paths unchanged.
- Have `setupNpmCompatCatalogPackage` in `tests/dogfood/npm-compat-catalog.mjs`
  return Stylelint's installed public entry. Move the byte checks from
  `tests/dogfood/setup-eslint.mjs` to `tests/dogfood/setup-pinned-package.mjs`
  and use the shared extraction helper for both. Keep generated drivers
  outside the installed package.
  Preserve the public entry, native result checks, and compiler diagnostics.
- Stage the verified Stylelint package outside the working copy. Give it
  the direct runtime dependencies from the frozen pnpm installation,
  resolving each where its importer sees it. Direct dependencies declaring
  optional peers get a private copy with links for required dependencies.
  The same public module is loaded by Node and by the compiler.
- Test the real graph and public namespace with a dedicated Stylelint
  regression. Run the package entry probe, both performance drivers and
  the upstream suite. Record any remaining failures separately.

## Verification

The isolated entry resolves 425 files (2,265,359 source characters) with
no missing dependencies. Node 25.9.0 loads the default export and obtains
the expected checksums of 18 and 47 for one iteration of the original
static and dynamic drivers (seed 4381). Both native drivers agree with
their respective operations through 11 iterations. These benchmarks
measure the type of `lint` and the input length. They do not lint CSS.

The 16-file differential test in
`tests/issue-10247-stylelint-package-imports.test.ts` also gives the
closed graph a static import of the unchanged `no-empty-source` rule.
The published `rules/index.mjs` getter resolves its computed import to
that same rule and reuses the promise. Calling the rule with PostCSS
root fixtures emits exactly one `Empty source (no-empty-source)` warning
for empty input and none for `a{}` on both Node and standalone Wasm.

With the ambient TypeScript peer, the installed entry timed out after
900,599 ms. The isolated full-package runs are separate from the rule
test. Until their checks finish, the last published entry timeout and
both benchmark failures still stand. This change does not update
dashboard results or claim full `stylelint.lint` support.
