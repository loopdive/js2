---
id: 8611
title: "IR path: a literal eval holding a character no token can hold throws its SyntaxError"
status: done
sprint: current
created: 2026-12-22
updated: 2026-12-22
completed: 2026-12-22
priority: low
horizon: xs
feasibility: high
reasoning_effort: low
task_type: implementation
area: ir
goal: ir-full-coverage
parent: 7354
assignee: ttraenkler/session-g
related: [7363, 8134]
---

# IR path: a literal eval holding a character no token can hold throws its SyntaxError

## Problem

`eval("var\u180Efoo;")` in a function has no eval provider, so the function traps. The text has a static SyntaxError,
and such a site throws it (#8134), but the proof does not take the parser's diagnostic for it: 1127, Invalid character.
ES2016 `language/white-space/mongolian-vowel-separator-eval` needs it.

The parser reports 1127 by its own Unicode tables, so a character of a later Unicode version, valid in an identifier,
gets it too; and for some ASCII characters it stands for more than the character.

## Implementation Plan

- **`src/frontend/eval/script.ts`**, beside the codes of #8134: 1127 counts where the character it points at is
  assigned, not ASCII, and no identifier part or white space by the engine's own Unicode tables.
- The same proof decides literal `Function` texts, which change with it.
- (Review) A text where `async` may be compared with `<` is no longer trusted: TypeScript reads `async<a, b>(/x/)` as a
  generic arrow function, so valid JavaScript threw. Main already had this for diagnostic 1138.
- No new site kind, module or lowering.

### Acceptance criteria

- Correctness: U+180E in a string, template, regular expression or comment, an unassigned character, a joiner in an
  identifier and a stray `#` stay as they are. No other test262 site changes.
- Quality: one predicate for what counts as a SyntaxError.

## Result (2026-12-22)

Of the 1,643 test262 files with an eval or `Function` call (2,876 sites), the predicate answers differently for one
(main `7220feeb` against this branch): `mongolian-vowel-separator-eval`. It passes on the Prepared path, standalone.
