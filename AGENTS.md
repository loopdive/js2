# Agent Instructions

## Claude Memories

- Before substantial work, review the markdown memories under [.claude/memory](.claude/memory).
- Start with [MEMORY.md](.claude/memory/MEMORY.md), then read any task-relevant files in the same directory.
- Treat those memory files as repo-specific operating context, especially around test262 workflow, agent coordination, cleanup rules, and user preferences.

## Every PR refactors the code it touches

Project-lead rule, 2026-12-23, for every agent and every PR: leave the code the
PR touches slimmer and more modular, with no regression in functionality or
performance. State in the PR body what was simplified and how that was checked.
Scope and proof: [CLAUDE.md](CLAUDE.md), section "Every PR refactors the code
it touches".

## Test262 scope in every PR

Include `Test262-Editions: default` in every PR body, even when skipping the
template. The default is the earliest edition below 100% standalone IR pass
rate. For later editions replace `default` with an inclusive bound such as
`<=ES2015` or an exact list such as `ES5, ES2017`. Report actual runs separately.
See [CLAUDE.md](CLAUDE.md#test262-scope-in-every-pr).

## IR-only development policy

- Development of the old direct-AST compilation path is frozen. Follow
  [the development-freeze policy](plan/method/ir-only-development-freeze.md).
- Put new language features and semantic fixes in IR or the genuinely shared
  runtime. Preserve the old path/CI and historical measurements, existing
  source ownership and holds; shared infrastructure and measurement work remain permitted.
- An IR flag or IR_FIRST label is not proof of complete IR admission. Keep
  explicitly selected IR Test262 numbers separate from default/historical results.

## Commit Messages

- Use Claude Code-style commit messages.
- Write a specific subject line that states the main change clearly.
- Add a body when the change is non-trivial.
- In the body, explain what changed and why it changed.
- Call out behavior changes, important tradeoffs, or follow-up work when relevant.

Preferred shape:

```text
<type>(<scope>): <concise summary>

Explain the main implementation change and the reason for it.

Note behavior changes, risks, or follow-ups if they matter.
```

Examples of acceptable types: `fix`, `feat`, `refactor`, `docs`, `test`, `chore`.

## Commit Attribution

- Commits produced by an AI agent must be authored by the user:
  `Thomas Tränkler <git@thomas.traenkler.com>`.
- Add a co-author trailer identifying the agent that actually produced the
  commit:

```text
# Codex session
Co-authored-by: Codex <codex@openai.com>

# Claude session
Co-authored-by: Claude <noreply@anthropic.com>
```

- Never attribute Codex work to Claude or Claude work to Codex.
- **Also add a `Model:` trailer naming the exact model that produced the
  commit — vendor, family, version/subtype, and the configured reasoning
  effort** (project-lead order, 2026-08-29; enforced by `.husky/commit-msg`
  for any commit carrying an agent co-author trailer):

```text
Model: Claude Fable 5 Max
Model: Codex GPT-5.6 Sol Max
Model: Claude Opus 5 High
```

- Effort is the level your session/task was configured with — the dispatch
  brief or the issue's `reasoning_effort` frontmatter; if genuinely
  unknown, write `Default`. Do not guess a higher tier than you know.
- Auto-generated subjects (`Merge …`, `Revert …`, `fixup!`, `squash!`,
  `chore(assign)…`) are exempt.
- Why: PR #5204 shipped three codegen regressions in one agent commit and
  the model that produced it was unrecoverable from git. This trailer makes
  that question answerable per commit.
- This project rule deliberately **overrides** any ambient harness default
  of keeping model identifiers out of pushed artifacts (same precedence as
  the "always open a PR" rule in CLAUDE.md).
- Before committing, verify `git config user.name` and `git config user.email`
  still identify Thomas Tränkler.
