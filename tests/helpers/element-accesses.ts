// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8665) What the IR says about the indices of the element accesses of a program, and the same program without it.
import { NeutralEmitter } from "../../src/ir/backend/neutral-emitter.js";
import { IrFunctionBuilder } from "../../src/ir/builder.js";
import { irVal, type IrValueId, type IrVecAccess } from "../../src/ir/nodes.js";

const I32 = irVal({ kind: "i32" });

/**
 * What becomes of a claim: the backend hears of it as it `ships`, or does not and `tests` the index itself, against the
 * room of the vector. That hides an index between the length and the room, so where a claim is `checked`, an index that
 * is not below the length becomes -1 before that test. A wrong claim then traps.
 */
export type ClaimMode = "ships" | "tests" | "checked";

/**
 * What `compile` answers, and how many of its element accesses claim to be in bounds and how many leave the test to the
 * backend.
 */
export async function elementAccesses<T>(compile: () => Promise<T>, mode: ClaimMode = "ships") {
  const { emitElemGet, emitElemSet } = NeutralEmitter.prototype;
  const { emitVecGet, emitVecSet, emitVecSetLength } = IrFunctionBuilder.prototype;
  const accesses = { claimed: 0, tested: 0 };
  const heard = (inBounds: true | undefined): true | undefined => {
    accesses[inBounds ? "claimed" : "tested"]++;
    return mode === "ships" ? inBounds : undefined;
  };
  NeutralEmitter.prototype.emitElemGet = function (layout, out, inBounds) {
    emitElemGet.call(this, layout, out, heard(inBounds));
  };
  NeutralEmitter.prototype.emitElemSet = function (layout, valueScratchLocal, out, inBounds) {
    emitElemSet.call(this, layout, valueScratchLocal, out, heard(inBounds));
  };

  /** `pop` shortens the vector first and then reads the element at the new length. */
  const newLength = new WeakMap<IrFunctionBuilder, IrValueId>();
  const checked = (b: IrFunctionBuilder, vec: IrValueId, index: IrValueId, access?: IrVecAccess): IrValueId => {
    if (!access?.inBounds || newLength.get(b) === index) return index;
    const isBelow = b.emitBinary("i32.lt_u", index, b.emitVecLenI32(vec), I32);
    return b.emitSelect(isBelow, index, b.emitConst({ kind: "i32", value: -1 }, I32), I32);
  };
  if (mode === "checked")
    Object.assign(IrFunctionBuilder.prototype, {
      emitVecGet(this: IrFunctionBuilder, ...[vec, index, type, access]: Parameters<typeof emitVecGet>) {
        return emitVecGet.call(this, vec, checked(this, vec, index, access), type, access);
      },
      emitVecSet(this: IrFunctionBuilder, ...[vec, index, value, access]: Parameters<typeof emitVecSet>) {
        emitVecSet.call(this, vec, checked(this, vec, index, access), value, access);
      },
      emitVecSetLength(this: IrFunctionBuilder, vec: IrValueId, length: IrValueId) {
        newLength.set(this, length);
        emitVecSetLength.call(this, vec, length);
      },
    });
  try {
    return { result: await compile(), accesses };
  } finally {
    Object.assign(NeutralEmitter.prototype, { emitElemGet, emitElemSet });
    Object.assign(IrFunctionBuilder.prototype, { emitVecGet, emitVecSet, emitVecSetLength });
  }
}
