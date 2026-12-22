---
id: 8606
title: "One record of the facts about the whole program, grouped by what a precompiled library needs"
status: in-progress
created: 2026-12-22
updated: 2026-12-22
priority: high
horizon: s
feasibility: medium
task_type: refactor
area: ir
goal: ir-full-coverage
sprint: current
related: [8374, 8373, 8455, 8584]
depends_on: [8455]
assignee: "ttraenkler/session-i"
---

# One record of the facts about the whole program

Step 2 of the production plan in #8374. The compiler decides much by looking at every source: whether `Math.floor` is
untouched, which object families the program holds, whether anyone reads `new.target`. A library compiled before cannot know
its later consumer. So both have to be compiled with the same facts, and the facts have to be readable in one place.

Today they are local variables in the body of `programDynamicContracts` (`src/ir/dynamic/source-dynamic-contracts.ts`), a
function of 300 lines on 2026-12-22 that also builds every contract from them.

## Implementation Plan

1. **`ProgramFacts`** in a new module `src/ir/dynamic/source-program-facts.ts`. The kind of a fact is the group it stands
   in, not a table beside it, so a new fact cannot be added without a decision:

   | Group | Facts | Rule for a library and its consumer (#8374) |
   |---|---|---|
   | `held` | `ProgramObjects` | the consumer takes the library's |
   | `costs` | `catches`, `builtinCaller`, `observesNewTarget`, `closuresBindReceivers`, `closuresReadArgumentsEntry` | always set for both |
   | `absent` | the pristine built-ins (`globals`), `isolatedSymbolBinding`, `ambientThisMayBeGlobal` | each text answers for itself |

   The record is beside its computation, not in `src/ir/program/`: the `absent` facts are questions about TypeScript nodes.
2. **`programFacts(...)`** computes them. It takes the lines from `programDynamicContracts` with the helpers only they use
   (`receiverBindings`, `programIsolatesSymbol`, `readsCatchPayload`). `programAbsences(...)` comes first, because the script
   variables are planned from it.
3. **`programDynamicContracts` reads the record** and keeps what belongs to one source text: script variables, names an
   `eval` creates, declaration values, block functions, the top-level `this`, strictness, provenance. These are not facts
   for a consumer, so they are not in the record.
4. **`LegalizationProgram`** is filled from the record.

**Small in place.** About 46 of 165 open PRs change `source-dynamic-contracts.ts` (GitHub API, 2026-12-22). No name in use
changes, and no line that stays is moved. The change is announced on PR 7526 before it is built.

**Not in this issue:** comparing two records, storing one, setting facts from outside. They have a user from step 4 of #8374.

**Acceptance**

- Module bytes are identical on the Prepared path for the 251 test262 files of #8584 and on the ordinary path for its 13
  example programs.
- A fact outside a group does not compile.
- Compile time does not change measurably.
- Quality: `programDynamicContracts` gets shorter by what moves out; nothing is computed twice; every export has a user in
  `src/`.

## Result (2026-12-22, base 9326a5a59 = PR 8536 at 53207c2de5 with main 8de701c9c)

- **Prepared path:** 356 test262 files (every 60th of nine directories; the sample of #8584 took fewer), 239 pass before and
  after, no verdict differs, all modules of these identical by SHA-256. Compile time of these 396 s before, 394 s after.
- **Ordinary path:** 13 of 13 example programs identical.
- **Related tests:** 21 files, 630 pass, 8 fail; the same 8 fail without the change.
- `programDynamicContracts`: 300 lines before, 282 after.
