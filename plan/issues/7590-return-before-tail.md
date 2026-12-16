---
id: 7590
title: "End statement-list lowering at an unconditional return"
status: done
completed: 2026-12-03
created: 2026-11-27
priority: high
goal: core-semantics
related: [7589]
---

# Honor an unconditional return before the last statement

## Implementation Plan

Use one statement prefix in `function-returns.ts` for selection, return-contract inference, and lowering. A direct return becomes the last executed statement, using the existing return emitter. Keep a suffix containing declarations when pruning could remove binding information. Declaration lowering and suffix pruning share the variable-binding check in `function-hoisting.ts`. Pruning requires proof that the owning function has already bound the variable.

Keep the existing declaration and return emitters, preserve pre-return effects and binding identity, and keep the main AST lowerer within its existing size budget. Compare the same 25 original early-return ES5 files in all 35 legal variants using the original Test262 harness and required Prepared standalone WasmGC.

## Verification

On the same main source and Test262 pin, the 25 original files went from 2/35 to 14/35 legal runtime variants. Both modes improved in six files. All 16 compiler refusals and five unrelated runtime failures were preserved. All passing artifacts had zero Wasm imports. Ten focused tests cover observable effects and bindings. The adversarial review found no blocking issue for direct statement-list returns. Nested conditional termination still follows the existing control-flow analysis.
