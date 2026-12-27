# Releasing

This repo publishes two npm packages in lockstep:

- **`@loopdive/js2`** — the scoped package (repo root `package.json`).
- **`js2wasm`** — an unscoped proxy that re-exports `@loopdive/js2`
  (`packages/js2wasm/package.json`).

Both are published by `.github/workflows/publish-npm.yml`, which triggers on a
`v*` git tag push and also publishes to JSR.

## The drift bug this flow fixes (loopdive/js2wasm#389)

Releases used to be cut as a bare lightweight tag — `git tag vX.Y.Z` — that
**never bumped `package.json`**. But `publish-npm.yml` publishes **whatever
`version` field `package.json` carries at the tagged commit**, not the tag name.
So the published version stayed pinned at `0.52.0` across thousands of commits,
and anyone building from the clone read a stale `0.52.0`. An external tester hit
this on loopdive/js2wasm#389.

The fix has two parts:

1. **A bump step that actually edits `package.json`** — `scripts/release.mjs`,
   which sets BOTH packages to the same explicit version.
2. **A CI guard** — the `verify-version` job in `publish-npm.yml` fails the
   publish unless the tag version equals BOTH `package.json` versions. This
   catches both the original drift bug and a forgotten lockstep proxy bump.

**Version tags are release-only.** The 44 legacy `v0.*` tags that caused #389
came from an old per-sprint / manual version-tagging habit. To prevent a repeat,
`vX.Y.Z` tags are cut **exclusively** via `node scripts/release.mjs <x.y.z>` (the
flow below). **Sprint-end must NOT create a version tag** — the sprint protocol
tags only `sprint/N` (+ `sprint-N/begin`); see `CLAUDE.md` and
`.claude/skills/sprint-wrap-up/SKILL.md`. Never `git tag vX.Y.Z` outside this flow.

## How to cut a release

Before step 0, **dispatch the full test262 run on `main` and wait for it to
go green** (`gh workflow run test262-sharded.yml --ref main -f full_run=true`, then check `merge shard reports`,
`promote merged report to main baseline` and `merge complete IR standalone
measurement`). `full_run` runs exactly what the daily schedule runs. Since
#7551 the merge queue gates only the IR current edition, and the full run is
otherwise daily (`docs/ci-policy.md`, "The merge-queue test262 gate").

0. **Write the CHANGELOG entry first and commit it.** `CHANGELOG.md` ships in the
   npm package, and it once sat at 0.52 while the package read 0.71 (#6795).
   `scripts/release.mjs` therefore refuses to run unless `CHANGELOG.md` has a
   level-2 heading for the target version — `## vX.Y.Z - YYYY-MM-DD` — and, since
   the release commit must contain only the version bump, that entry has to be
   committed before you run it. The entries for v0.56.0–v0.71.0 were generated
   from `git tag` and each range's merged-PR titles; hand-write or trim the next
   one the same way, and put its in-flight notes under `## Unreleased` until
   then.

1. **Bump both packages, commit, and tag — in one step, on a clean tree:**

   ```bash
   node scripts/release.mjs <x.y.z>        # explicit version, e.g. 0.53.0
   # or a semver keyword, computed from the current root version:
   node scripts/release.mjs patch          # 0.52.0 -> 0.52.1
   node scripts/release.mjs minor          # 0.52.0 -> 0.53.0
   node scripts/release.mjs major          # 0.52.0 -> 1.0.0
   ```

   (`pnpm run release <x.y.z>` works too.) The script resolves a single concrete
   target version `V` and applies the **same** string to the root package and the
   `packages/js2wasm` proxy via `pnpm version --no-git-tag-version`, so the two
   can't diverge. It asserts both versions match, then makes **one** commit
   `release: vV` containing both `package.json` files (plus `pnpm-lock.yaml` if it
   changed) and **one** annotated tag `vV` pointing at that commit. This is the
   plain `pnpm version` experience, but covering both packages in a single
   commit + tag.

   The script refuses to run on a dirty tree (so the release commit contains only
   the version bump), refuses if the tag already exists, and refuses if
   `CHANGELOG.md` has no entry for the version (step 0). It does **not**
   push — see the warning below.

2. **Review the commit and tag:**

   ```bash
   git show vX.Y.Z      # the release: vX.Y.Z commit + the bumped package.jsons
   git log -2 --stat    # + a `chore(benchmarks): refresh for vX.Y.Z` commit, if any
   ```

   After tagging, the script runs `pnpm run refresh:benchmarks` and commits any
   changed tracked file under `benchmarks/results/` on top of the tag, so the
   numbers ship in the reviewed release PR (`--skip-benchmarks` opts out). This
   replaced a `.husky/pre-push` side effect that committed them, unreviewed and
   bypassing hooks, when the tag was pushed (#6799).

3. **Push the BRANCH and open a `release: vX.Y.Z` PR — do NOT push the tag yet.**

   ```bash
   git push origin <your-branch>          # pushes the branch + its commits
   gh pr create --base main --title "release: vX.Y.Z" ...
   ```

   > ⚠️ **Never `git push --tags` / `--follow-tags` before the PR merges.**
   > `publish-npm.yml` fires on **any** `vX.Y.Z` tag push and would publish
   > un-reviewed code. Push the branch only; the tag stays local until merge.

4. **After the PR merges, push the tag to trigger publish:**

   ```bash
   git fetch origin
   git push origin vX.Y.Z
   ```

   The tag push triggers `publish-npm.yml`. Its `verify-version` job strips the
   leading `v`, reads both `package.json` versions, and **fails the publish if
   either differs** from the tag. Only when they match does it publish
   `@loopdive/js2`, the `js2wasm` proxy, and JSR. The JSR job builds a
   name-preserving minified `dist/` package, retains only the declarations
   reachable from its three public entries, and rejects declaration syntax
   that the registry forbids (including global/module augmentation). It also
   refuses to publish at 18 MiB, leaving 2 MiB of headroom below JSR's
   aggregate package limit.

## Why the tag travels with the branch (and the merge-method dependency)

The script tags the release commit **on your branch**, and the tag stays valid
after merge because the merge queue uses a **merge commit** (`mergeMethod = MERGE`,
confirmed for this repo) — the merge commit keeps your tagged commit reachable in
`main`'s history. So you push the same `vX.Y.Z` tag after merge and it points at a
commit that _is_ on `main`.

> **If the repo ever switches `main` to squash or rebase merges**, the branch
> commit (and therefore the branch tag) would be rewritten or dropped on merge,
> leaving the tag dangling off `main`. In that case this flow must change to
> _tag the merge commit_ after it lands (`git tag vX.Y.Z <merge-sha>`) rather
> than tagging on the branch. The `verify-version` guard is the backstop either
> way: a tag pointing at the wrong commit fails the publish instead of shipping a
> stale version.

## `workflow_dispatch` dry-run

`publish-npm.yml` can be run manually via `workflow_dispatch` for a pack/publish
dry-run. The read-only preview verifies both package versions, the proxy
dependency and the JSR manifest. On a tag it checks the tag too. It has no
OIDC permission and runs no registry uploads. A preview for `target=jsr`
checks just the compact build after the shared version check.

For an actual release, each registry publisher has its own OIDC grant.
The main npm job builds before packing. Both npm jobs upload the exact archives
whose SHA-256 checksums they record. For JSR the summary identifies the
sorted input manifest, since the CLI constructs the archive internally.
Check the job summaries for tool versions and each publisher's result.
Keep the pinned action commits and CLI versions current when updating
the Node toolchain.

For an isolated JSR recovery after a partial release, select `target=jsr` and
`dry-run=false`. This skips both npm jobs and publishes JSR from the selected
ref. Use it only after confirming the exact version is absent from JSR and all
version carriers on that ref match; manual dispatch bypasses the tag verifier.
The compact-build declaration gate is load-bearing: `jsr publish --dry-run`
does not exercise every registry-side syntax policy.
