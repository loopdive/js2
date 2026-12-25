// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * `vec.*`: length, element read and write, `set_length`, and fixed-size literals of a lowered array.
 */
import { asVal, type IrInstr, type IrType } from "../nodes.js";
import type { IrVecLowering } from "../backend/handles.js";
import type { IrLowerResolver } from "../backend/lower-contracts.js";
import { type IrBodyLoweringContext, unhandledInstruction } from "./body-context.js";
import { lowerIrTypeToValType } from "./value-types.js";

type VecInstr = Extract<IrInstr, { kind: "vec.len" | "vec.get" | "vec.set" | "vec.set_length" | "vec.new_fixed" }>;

export function emitVecInstr<S>(instr: VecInstr, ctx: IrBodyLoweringContext<S>, out: S): void {
  const { func, resolver, emitter, emitValue, typeOf, resolveVecType, ensureVecDataScratch, ensureVecElementScratch } =
    ctx;
  switch (instr.kind) {
    case "vec.len": {
      const vec = resolveVecType(typeOf(instr.vec));
      if (!vec) throw new Error(`ir/lower: resolver cannot lower vec for vec.len (${func.name})`);
      emitValue(instr.vec, out);
      emitter.emitVecLen(vec, out);
      // JS length is f64; certified internal counted loops retain the physical i32.
      if (instr.integer !== true) emitter.emitUnary("f64.convert_i32_s", out);
      return;
    }
    case "vec.get": {
      const vec = resolveVecType(typeOf(instr.vec));
      if (!vec) throw new Error(`ir/lower: resolver cannot lower vec for vec.get (${func.name})`);
      // Stack: dataArray, index → element
      emitValue(instr.vec, out);
      emitter.emitVecDataPtr(vec, out);
      emitValue(instr.index, out);
      emitter.emitElemGet(vec, out, instr.inBounds);
      if (isFloat32Number(vec, instr.resultType)) emitter.emitNumericConversion("f64.promote_f32", out);
      return;
    }
    case "vec.set": {
      const vec = resolveVecType(typeOf(instr.vec));
      if (!vec) throw new Error(`ir/lower: resolver cannot lower vec for vec.set (${func.name})`);
      emitValue(instr.vec, out);
      emitter.emitVecDataPtr(vec, out);
      emitValue(instr.index, out);
      emitValue(instr.newValue, out);
      if (isFloat32Number(vec, typeOf(instr.newValue))) emitter.emitNumericConversion("f32.demote_f64", out);
      emitter.emitElemSet(
        vec,
        ensureVecElementScratch(asVal(typeOf(instr.newValue)) ?? vec.elementValType),
        out,
        instr.inBounds,
      );
      return;
    }
    case "vec.set_length": {
      const vec = resolveVecType(typeOf(instr.vec));
      if (!vec) throw new Error(`ir/lower: resolver cannot lower vec for vec.set_length (${func.name})`);
      emitValue(instr.vec, out);
      emitValue(instr.length, out);
      emitter.emitVecSetLength(vec, out);
      return;
    }
    case "vec.new_fixed": {
      // #1804 — build a fixed-length vec from its element SSA values.
      lowerIrTypeToValType(instr.elementType, resolver, func.name);
      const vec = resolveVecType(
        instr.resultType ?? { kind: "vec", elementType: instr.elementType, nullable: false },
        instr.alloc,
      );
      if (!vec) {
        throw new Error(`ir/lower: resolver cannot lower vec for vec.new_fixed (${func.name})`);
      }
      // Push e0…eN in order (deepest first), then build the data array +
      // wrap in the vec struct via a scratch local for the (length, data)
      // field order.
      for (const el of instr.elements) emitValue(el, out);
      const dataScratch = ensureVecDataScratch(vec.arrayTypeIdx);
      emitter.emitVecNewFixed(vec, instr.elements.length, instr.capacity ?? instr.elements.length, dataScratch, out);
      return;
    }
    default:
      unhandledInstruction(instr, "emitVecInstr");
  }
}

/** (#9480) The array that a class instance is whose shape has `elements`. */
export function bareArrayLowering(type: IrType, resolver: IrLowerResolver, funcName: string): IrVecLowering | null {
  if (type.kind !== "class" || !type.shape.elements) return null;
  const { typeIdx } = resolver.resolveClassRecord!(type.shape);
  const elementValType = lowerIrTypeToValType(type.shape.elements, resolver, funcName);
  const fields = { vecStructTypeIdx: typeIdx, lengthFieldIdx: 0, dataFieldIdx: 0 };
  return { ...fields, arrayTypeIdx: typeIdx, elementValType, isBare: true };
}

/** (#9091) The element of a Float32Array is a JavaScript number outside of it. */
function isFloat32Number({ elementValType }: IrVecLowering, value: IrType | null): boolean {
  return elementValType.kind === "f32" && value !== null && asVal(value)?.kind === "f64";
}
