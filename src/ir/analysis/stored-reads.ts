// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { IN_BOUNDS, type IrInstr, type IrValueId } from "../core/nodes.js";
import { irTypeEquals, type IrType } from "../core/types.js";

/** The writes to a location that holds every value of its type as it is. */
type AnsweringWrite = Extract<IrInstr, { readonly kind: "global.set" | "refcell.set" | "vec.set" }>;

export const mayAnswerRead = (instr: IrInstr): instr is AnsweringWrite =>
  instr.kind === "global.set" || instr.kind === "refcell.set" || instr.kind === "vec.set";

export interface StoredRead {
  readonly read: IrInstr;
  readonly value: IrValueId;
}

/**
 * The read that `write` answers: right behind it, it sees the stored value. An element may be stored in fewer bits than
 * it has as a value, and answers none then. The fields of `read` stand in the order the builder gives them, because its
 * key is compared with that of a built one.
 */
export function readAnsweredBy(
  write: AnsweringWrite,
  typeOf: (value: IrValueId) => IrType | undefined,
): StoredRead | undefined {
  switch (write.kind) {
    case "global.set": {
      const resultType = typeOf(write.value);
      if (!resultType) return undefined;
      return { read: { kind: "global.get", target: write.target, result: null, resultType }, value: write.value };
    }
    case "refcell.set": {
      const resultType = typeOf(write.value);
      if (!resultType) return undefined;
      return { read: { kind: "refcell.get", cell: write.cell, result: null, resultType }, value: write.value };
    }
    case "vec.set": {
      const vec = typeOf(write.vec);
      const resultType = typeOf(write.newValue);
      if (vec?.kind !== "vec" || !resultType || !irTypeEquals(vec.elementType, resultType)) return undefined;
      const access = write.inBounds ? IN_BOUNDS : {};
      const read: IrInstr = {
        kind: "vec.get",
        vec: write.vec,
        index: write.index,
        ...access,
        result: null,
        resultType,
      };
      return { read, value: write.newValue };
    }
  }
}
