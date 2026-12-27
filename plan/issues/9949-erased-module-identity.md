---
id: 9949
title: "Preserve module identities when erasing TypeScript"
status: done
created: 2026-12-27
updated: 2026-12-27
priority: high
reasoning_effort: high
feasibility: medium
task_type: bugfix
area: ir
goal: npm-library-support
related: [8980, 9854]
---

# Preserve module identities when erasing TypeScript

On 5d49e835797fd an explicit entry.ts compiled the body of entry.js
when that file was listed second. Importing both values from a third
module gave 2222 instead of 1122. The same issue affects TSX and MTS.

## Implementation Plan

- Check normalized file identities before constructing the output graph
  in src/ir-option/javascript-program.ts. If erasing suffixes would collapse
  two paths, preserve the original keys across the whole graph. Preserve the
  original specifiers and resolution table together. Keep erasing syntax.
  Do not synthesize private file names that can collide with real modules.
- In src/ir-option/typescript-text/erase-types.ts keep computed dynamic imports
  and literal imports consistent with the chosen naming policy. In
  src/ir-option/compile.ts refuse duplicate normalized input identities
  explicitly, before an entry is selected.
- Check both file orders, distinct entries, combined imports, live bindings,
  source map origins and explicit resolutions on both standalone targets.
  Preserve normal noncolliding programs.


## Local verification

On 5d49e835797fd the two modules imported together returned 2222,
as if both imports referenced the JavaScript file. With the fix the
result is 1122 for TypeScript, TSX and MTS with their respective siblings.
All 12 new tests pass on the two IR backends combined. The larger run
passed 82 of 87. The five failures and Vitest worker timeout reproduce
without this change. Four assertions expected structuredClone rejection
and one expected the host timezone in the guest Date string.
