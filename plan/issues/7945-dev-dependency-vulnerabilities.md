---
id: 7945
title: "Dev dependencies: 5 critical and 59 high advisories (vitest/tinypool, decompress, axios, hono, eslint chain) — update and keep updated"
status: ready
sprint: Backlog
created: 2026-12-09
updated: 2026-12-09
priority: high
horizon: s
feasibility: easy
reasoning_effort: medium
task_type: infrastructure
area: tooling
language_feature: n/a
goal: ci-hardening
parent: 7936
related: [7937]
---

# #7945 — vulnerable dev dependencies

## Measurement

`pnpm audit --json` on main `a9df2da8`, 2026-12-09: 5 critical, 59 high,
100 moderate, 16 low. GitHub's push banner reports 145 Dependabot alerts on
the default branch (7 critical, 40 high, 80 moderate, 18 low).

None reaches the published package: its only runtime dependency is
`typescript` (`binaryen` is a peer). They do reach every dev machine, agent
container and CI runner that runs `pnpm install` and the test suites.

Critical:

| Package | Path | Advisory |
|---|---|---|
| `tinypool` | `vitest > tinypool` | prototype-pollution gadget to RCE in worker options |
| `decompress` ≤ 4.2.1 | `@bytecodealliance/componentize-js > @bytecodealliance/weval > decompress` | archive extraction writes outside the target directory |
| `cross-spawn` 7.0.x | `eslint > cross-spawn` | command injection on Windows |

High, direct dev dependencies: `axios` < 1.20.0 (7 advisories, including
prototype-pollution gadgets and proxy bypass), `hono` < 4.12.25 (CORS
middleware reflects any origin with credentials). Transitive: `brace-expansion`,
`minimatch`, `fast-uri`, `js-yaml`, `lodash`, `flatted`, `follow-redirects`,
`form-data`, `dompurify` (via `monaco-editor`, used by the playground),
`nanoid`.

`axios` and `hono` are here as npm-compat test subjects. Updating them may
change npm-compat results; that is expected and should be re-baselined, not
avoided.

## Implementation Plan

1. `pnpm update` within ranges, then raise ranges for `vitest`, `axios`, `hono`,
   `eslint`, `vite-plugin-dts`; add `pnpm.overrides` for transitive ones that
   have no fixed parent release (`decompress`, `brace-expansion`, `fast-uri`).
2. If `@bytecodealliance/componentize-js` has no release without `decompress`
   ≤ 4.2.1, override it or move componentize-js to an optional install used
   only by the component-model tests.
3. Re-run the root suite, equivalence gate and npm-compat lane; re-baseline
   npm-compat through its normal promotion workflow.
4. Add the `npm` ecosystem to the Dependabot config from #7937 (weekly,
   grouped) so this does not accumulate again.

## Acceptance criteria

- `pnpm audit --audit-level high` reports 0 high and 0 critical, or every
  remaining one is listed here with the reason it cannot be fixed yet.
- Dependabot update PRs are configured for `npm` and `github-actions`.
