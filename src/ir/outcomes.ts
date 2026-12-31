// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Typed terminal outcomes for the AST -> IR preparation boundary.
 *
 * Diagnostic text is deliberately not policy-bearing. Callers decide whether
 * a unit may retain its legacy body from the discriminant and stable code; the
 * detail remains available only to make failures actionable.
 */

export type {
  IrPreparationStage,
  IrUnsupportedCode,
  IrInvariantCode,
  IrPreparationFailure,
} from "../shared/contracts/ir-preparation-failure.js";

export {
  IrUnsupportedError,
  IrInvariantError,
  demoteToLegacy,
  refuseUnselected,
  classifyIrFailure,
} from "../shared/contracts/ir-preparation-errors.js";
