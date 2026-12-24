---
id: 8606
title: "One record of the facts about the whole program, grouped by what a precompiled library needs"
status: done
completed: 2026-12-22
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
   | `held` | `ProgramObjects` | the consumer takes the library's, but for the restrictions below |
   | `costs` | `catches`, `builtinCaller`, `observesNewTarget`, `closuresBindReceivers`, `closuresReadArgumentsEntry` | set for both; for `catches` and `observesNewTarget` see below |
   | `absent` | the pristine built-ins (`globals`), `isolatedSymbolBinding`, `ambientThisMayBeGlobal` | each text answers for itself; where the library may do it, its consumer may not rely on it either |

   The record is beside its computation, not in `src/ir/program/`: the `absent` facts are questions about TypeScript nodes.
2. **`programFacts(...)`** computes them. It takes the lines from `programDynamicContracts` with the helpers only they use
   (`receiverBindings`, `programIsolatesSymbol`, `readsCatchPayload`). `programAbsences(...)` comes first, because the script
   variables are planned from it.
3. **`programDynamicContracts` reads the record** and keeps what belongs to one source text: script variables, names an
   `eval` creates, declaration values, block functions, the top-level `this`, strictness, provenance. These are not facts
   for a consumer, so they are not in the record.
4. **`LegalizationProgram`** takes `objects`, `catches`, `sharedBuiltinCaller` and `observesNewTarget` from the record.

`coercesReceiver` has no field: its whole effect is that the program holds the global object and the wrappers, which is in
`held`.

**Left for later steps of #8374, so that this one only moves code**

| What | Why it matters | Step |
|---|---|---|
| `ProgramObjects` also holds restrictions: `regexpUnbuiltMatchParts`, `namesSymbol` without the family | a consumer answers for these itself instead of taking the library's | 5 |
| `observesNewTarget` set in vain: `new` on a Proxy without a `construct` trap aborts (`dynamic-proxy-invocation.ts`) | #8374 wants it always set: the case has to be built first | 4 |
| `catches` set in vain: refuses a throw the carrier has no kind for and a read of `stack`, and aborts the walk to %Error% | the same | 4 |
| `sharedToPrimitive` with its owner | follows from who owns the shared functions, the image | 4 |
| `unboundGlobalName`, `scriptVarOfRealmGlobal`, `valuelessGlobalVars`, `unchangedGlobalMember`, the write of `Function` in `literal-dynamic-code.ts`, the `Object.create` proof in `program-source.ts` | further answers over all sources that stay where they are asked | 5 |
| `scriptReceiverWrites`, `onlyEntryAndGlobalEval` | ask whether the script is the only text; with a library in front it is not | 3 |

**Small in place.** About 46 of 165 open PRs change `source-dynamic-contracts.ts` (GitHub API, 2026-12-22). No name in use
changes; of the lines that stay, only the strictness closure moves, to where the facts need it. The change is announced on PR 7526 before it is built.

**Not in this issue:** comparing two records, storing one, setting facts from outside. They have a user from step 4 of #8374.

**Acceptance**

- Module bytes are identical on the Prepared path for at least the 251 test262 files of #8584 and on the ordinary path for its 13
  example programs.
- A fact written into the record outside a group does not compile; no group is filled by a spread of unnamed answers.
- Compile time does not change measurably.
- Quality: `programDynamicContracts` gets shorter by what moves out; nothing is computed twice; every export has a user in
  `src/`.

## Result (2026-12-22, base 9326a5a59 = PR 8536 at 53207c2de5 with main 8de701c9c)

- **Prepared path:** 356 test262 files (every 60th of nine directories, without async, module and negative tests). 239 compile
  and start, before and after, and their modules are identical by SHA-256. The other 117 end the same way, a refusal with the
  same first message. Compile time of the 239: 398 s before, 400 s after, within the noise of two parallel runs.
- **Ordinary path:** 13 of 13 example programs identical.
- **Related tests:** 21 files, 630 pass, 8 fail; the same 8 fail without the change.
- `catches` is now computed with the other facts, so also for a program refused before its first legalization: one more walk
  over the sources there, no other answer.
- `programDynamicContracts`: 300 lines before, 274 after.
- **Review** (fresh context): no change of behaviour found. Ten findings on the record's claims, the plan and the shape, all
  fixed; the two costs that are not only costs are in the table above.
