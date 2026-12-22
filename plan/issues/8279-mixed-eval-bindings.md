---
id: 8279
title: "Keep private lexical declarations local in mixed Annex B eval"
status: done
completed: 2026-12-21
created: 2026-12-21
updated: 2026-12-21
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7363, 7980]
assignee: "ttraenkler/codex"
---

# Mixed global eval bindings

A sloppy eval may contain two block functions where only one creates a global binding. A lexical collision cancels the Annex B copy for that name alone. Rejecting the whole source loses the other binding. Giving every declaration in the source a global cell also writes the private lexical initializer to the wrong place.

## Scope

- Reuse the lexical initialization and closure checks before admitting a mixed source.
- Include only eligible function names in the global declaration plan. Allocate their cells at eval entry, even for an untaken branch.
- Match variable and function declarations against the publication plan during lowering. Keep a lexical declaration and a cancelled function local.
- Keep ambiguous same-name publication, catch environments in mixed sources, reads before initialization and captured private lexicals outside this proof. Existing global mutation checks still apply.

## Validation

Compare direct and indirect eval against a fresh Node context. Exercise taken and untaken branches, an existing outer binding, lexical reads across a declaration, an intentionally wrong result and three unsupported cases. Recheck all ES5 and ES2015 files classified under `annexB/language/eval-code/` using the standalone IR runner. The edition manifest assigns all 469 files in that selection to ES5. Baseline on 346804e9cb99b, 2026-12-21, is 367 verified IR passes. No changes to the harness or Test262.
