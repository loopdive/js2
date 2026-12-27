// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

export {
  effectsOf,
  ownEffectsOf,
  writesMemory,
  effectsArePure,
  effectsConflict,
  canRunInside,
  isSideEffecting,
} from "./analysis/effects.js";
export type { IrEffects } from "./analysis/effects.js";
