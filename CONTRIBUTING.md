# Contributing to js2wasm

Start with the [compiler tour](docs/compiler.md) for a runnable example and a
map of the source tree. Read the [contributor terms](#contributor-license-agreement-cla)
before opening a pull request.

## Development Setup

Use a Node.js release with WasmGC and exception handling, such as Node.js
25.9.0. Use the pnpm version pinned in [package.json](package.json).

```bash
git clone https://github.com/loopdive/js2.git
cd js2
pnpm install
node --import tsx src/cli.ts --help
```

This runs the compiler from the checkout. Use `pnpm dev` for playground work.

## Minimum Local Checks

Run the checks for your change. For example, a change to the shared compilation
of WasmGC and linear memory can start with the following commands.

```bash
pnpm typecheck
pnpm lint
npm test -- tests/issue-9824-beside-linear-option.test.ts
```

Choose the relevant test files and add a focused regression test. Check a
returned value, output or exception. See [how to diagnose and
test a change](docs/compiler.md#diagnose-and-test-a-change).

## Test262

For an ECMAScript change, initialize the pinned corpus and select the target.
This example selects one original Test262 file.

```bash
git submodule update --init --checkout test262
TEST262_TARGET=standalone \
  TEST262_PATH_FILTER=built-ins/Array/isArray/name.js pnpm run test:262
```

The [runner](scripts/run-test262-vitest.sh) normally builds in an isolated
worktree. With local edits or if worktree creation fails, it uses the current
checkout. Check the selected file and its verdict
under `benchmarks/results/`. A green process exit alone cannot tell you that
the test ran and passed. Compare like-for-like runs with the same target,
harness and file list. Record failures as well as improvements.

## Contribution Expectations

- Keep changes focused.
- Add regression tests for bug fixes where practical.
- Slim down and modularize the code your change touches, without regressions in functionality or performance.
- Prefer one general rule, implemented once, over a special case for each situation. A review checks this before the merge, and a solution that is too specific is generalized first.
- Do not mix cleanup of code you do not otherwise touch into a compiler change.
- Preserve the current compiler architecture and repo conventions unless the change explicitly aims to refactor them.

## Agent-Assisted Contributions

You can contribute with or without an agent. Find planned work in the
[dashboard](https://js2wasm.loopdive.com/dashboard/) or the flat
[issue directory](plan/issues/). Check the issue status and existing work
before starting. Editing a local copy does not reserve an issue.

For agent-assisted work follow [AGENTS.md](AGENTS.md) and [the repository
workflow](CLAUDE.md). The [CODEOWNERS](CODEOWNERS) file lists paths requiring
maintainer review.

## Contributor License Agreement (CLA)

Contributions to this repository require agreement to the Loopdive contributor terms.

By contributing code, documentation, tests, or other material to this repository, you agree that:

- you have the right to submit the contribution
- you grant **Loopdive GmbH** an irrevocable, worldwide, perpetual, sublicensable license to use, reproduce, modify, distribute, relicense, and otherwise exploit your contribution under any license terms
- you agree that Loopdive GmbH may use your contribution in both open-source and commercial licensing contexts

If you do not agree to these terms, do not submit a contribution.

This CLA exists so Loopdive GmbH can sustainably steward the project over the long term — keeping it maintained, funded, and relicensable should open-source license standards evolve — while the source is distributed under the Apache 2.0 with LLVM Exceptions license.

### How acceptance is recorded (the `cla-check` gate)

Acceptance is recorded affirmatively and audibly — there is no third-party
service. The `cla-check` GitHub Action (`.github/workflows/cla-check.yml`)
gates every pull request:

1. When you open a PR, the gate checks whether your GitHub account has a
   recorded acceptance in `.github/cla/signatures.json` at the **current CLA
   version**.
2. If not, the gate fails and a bot posts a one-time comment asking you to
   accept. **Comment this exact phrase on your PR:**

   > I have read and agree to the CLA

3. The Action then appends a signature record
   (`{login, name, pr, commit_sha, cla_version, signed_at}`) to
   `.github/cla/signatures.json`, commits it as `github-actions[bot]`, and the
   `cla-check` turns green. Your acceptance is now part of the repo's history.

**Exempt contributors** — members of the `loopdive` organization, the
maintainer, and automation bots (`github-actions[bot]`, `dependabot[bot]`, any
`*[bot]`) are exempt and pass the gate automatically with no signature. Only
external (non-member) human contributors need to comment the phrase. The
exemption is resolved live via the GitHub org-membership API, with an explicit
fallback allowlist at `.github/cla/allowlist.json`.

**CLA version / re-acceptance** — the CLA version is derived from the content
hash of [`CLA.md`](./CLA.md) (`CLA_VERSION` in `.github/cla/cla-gate.mjs`). A
signature is only valid for the version it was recorded against, so if the CLA
terms ever change, the version bumps and contributors are asked to re-accept
the updated terms. Past acceptances of the old terms remain in the audit trail.

## Pull Requests

When opening a PR:

- explain the problem being solved
- describe any conformance or behavior impact
- include the relevant tests or rationale if tests are not added
- describe what you simplified and how you checked for regressions
- keep the [PR template](.github/PULL_REQUEST_TEMPLATE.md) line `Test262-Editions: default`
  or specify the affected editions. Report the tests you actually ran separately.

PRs are gated by the `cla-check` workflow described above. For external
contributors this means: open the PR, then comment the agreement phrase so the
gate can record your acceptance.

## License

The repository source is licensed under **Apache-2.0 WITH LLVM-exception**. See [LICENSE](./LICENSE).

Contributions are accepted only under the CLA terms above.
