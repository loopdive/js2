---
id: 9132
title: "Prepared IR path: a literal Function(…) in any module, and the global object it answers under a name of its own"
status: done
completed: 2026-12-24
created: 2026-12-24
updated: 2026-12-24
priority: high
horizon: s
feasibility: medium
task_type: implementation
area: ir
goal: ir-full-coverage
sprint: current
related: [7487, 8679, 8762, 8907]
assignee: "ttraenkler/npm-corpus"
import-cycles-allow:
  - twoWayDirEdges[ir->frontend]: 15 # 2026-12-24 (#9132): literal-dynamic-code.ts is split in two, and both halves parse their texts with frontend/eval/script.ts, as the one file did.
---

# `Function("return this")()` in a package

lodash and every package made of its parts hold this line (measured 2026-12-24: lodash, lodash.merge, lodash.isequal):

```js
var root = freeGlobal || freeSelf || Function('return this')();
```

A `Function` whose text is known joins the program as a script of its own (#7487), but only for a site of the entry. In
a package the site stands in another module, so the program was refused with `Function(…) (dynamic code)`. Behind it
stood two more: lodash writes by keys it computes, so the global `Function` may not be the built-in, and then it reads
the built-ins off the object by a name of its own (`root.Symbol`, `getNative(root, 'Map')`), which the realm did not store.

## Implementation Plan

- `src/ir/eval/function-site-texts.ts` (new): what a `Function` site's text is, moved out of `literal-dynamic-code.ts`
  (1,411 lines), and the sites of a list of files. A `Function` text sees only the global scope, never its site's
  (§20.2.1.1.1), so the file of the site does not matter. `eval` stays with the entry.
- `src/ir/eval/literal-dynamic-code.ts`: the texts, the pairing and the receipt add the sites of the other sources,
  numbered on from the entry's by file name. A text depends on the source of its site.
- The guard of #8762, which asks for the global `Function` when the site runs, holds in every standalone program, not
  only where the entry is a Script.
- `src/ir/dynamic/source-dynamic-contracts.ts`: the read of a live built-in name is a dynamic read, so `new Set(iterable)`
  compiles in a program that also reads the built-ins off the object.
- `src/ir/realm/global-names-by-key.ts`: a name that a source gives the global object counts as the object. As before,
  the names found decide which built-ins are stored, never what is right: a name it misses still aborts.
- A constructor read off the object under a name of the program's is called and constructed as a value: main holds the
  constructors the source spells since the merge of #8983.

Acceptance: `tests/issue-9132-function-text-in-every-module.test.ts` agrees with Node; lodash.merge and lodash.isequal
give Node's answers; no test262 file with a changed set of stored names changes its verdict.

## Result

As planned. A replaced `Function` used to refuse the program; the site now calls what the name holds, or the write ends
the program by name (rows of #7487, #7980 and #8679 adapted). `built-ins/String/prop-desc.js` and 40 other test262 files
that name built-ins beside the global object keep their verdicts; `built-ins/DataView/dataview.js` passes now.

lodash.merge 1 of 1 and lodash.isequal 2 of 2 sample calls right (0 before). lodash 4 of 5 (0 before). No
sample call of the 134 packages is lost against main.

Left out: the object under the name of an import (`import root from "./_root.js"`, as lodash-es has it), and a text with a
static SyntaxError outside a sole script; both stop with their name, as before.
