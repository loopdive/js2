/** Compatibility bindings; the complete vector identity implementation lives in core. */
export {
  IR_VEC_ELEM_SET_PREFIX,
  IR_VEC_NEW_SIZED_PREFIX,
  IR_TYPED_ARRAY_NEW_PREFIX,
  IR_HOLEY_ARRAY_NEW,
  IR_HOLEY_ARRAY_ELEM_SET,
  irVectorRuntimeElementKind,
  irVecElemSetSymbol,
  irTypedArrayNewSymbol,
  irVecNewSizedSymbol,
  irVecOperationSymbol,
  parseIrVectorRuntimeElement,
} from "./core/vector-runtime.js";
export type { IrVectorOperation, IrVectorRuntimeElementKind } from "./core/vector-runtime.js";
