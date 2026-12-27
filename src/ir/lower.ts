// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

// Explicit compatibility surface. Implementations live at their owning seams.
export { lowerIrFunctionBody } from "./lower-generic.js";
export { lowerIrTypeToValType } from "./lowering/value-types.js";
export { bufferHasBrLabel } from "./core/labels.js";
export { collectBufferUses } from "./lowering/buffer-walks.js";
export { wasmValueTypeConverter, projectIrFunctionSignature, lowerIrFunctionToWasm } from "./backend/wasm-lowering.js";
export { emitConstInstr } from "./backend/wasm-constants.js";
export type {
  IrLowerResolver,
  IrLowerResult,
  IrLoweredValue,
  IrLoweredBody,
  IrLoweredSignature,
  IrBoxedLowering,
  IrClassLowering,
  IrClosureLowering,
  IrDynamicLowering,
  IrFnctorLowering,
  IrObjectStructLowering,
  IrRefCellLowering,
  IrUnionLowering,
  IrVecLowering,
} from "./backend/lower-contracts.js";
