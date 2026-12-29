---
name: Devs self-serve next task from TaskList after merge
description: After opening a PR, devs claim the next unowned task from TaskList themselves — tech lead does not re-dispatch, and nobody waits for CI.
type: feedback
originSessionId: 0ffbd21c-b73d-429a-a76d-4fb742ea9794
---
**Dev protocol: push PR → claim the next task. Nobody waits for CI or polls it.** The server enqueues the PR, and
`/dev-self-merge` says how a dev hears of a failure.

**How to apply:**
- Tech lead must keep `TaskList` populated so there's always work after each merge
- Each task entry must reference a `plan/issues/NNNN.md` with full context — devs shouldn't need a briefing message
- Dev protocol on completion:
  1. Merge `origin/main` into branch, push, `gh pr create`
  2. `TaskList` → claim next unowned task
- Dev should escalate to tech lead for: blockers, regressions >10, file-lock conflicts, scope questions
- Dev should NOT message tech lead for: "what's next after this merge" — just claim from the list

**Corollary for the tech lead:**
- When queuing work, prefer `TaskCreate` + broadcast over individually messaging each idle dev
- Treat idle notifications as a signal to check the TaskList, not as a trigger to compose a personalized dispatch message
- Brief a dev individually only for one-off / urgent infra work (e.g., CI hotfix) that isn't in the normal queue
