// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9872) The arrays of JavaScript that hold nothing but numbers, for code that no JavaScript spells. */
import type { IrFunctionBuilder } from "../builder.js";
import type { IrValueId } from "../core/nodes.js";

export interface NumberArrays {
  /**
   * What `found` gives for the vector of `value`, where that is such an array with all its elements there, and else what
   * `other` gives. A hole in the vector is a NaN.
   */
  numbersOf(
    builder: IrFunctionBuilder,
    value: IrValueId,
    found: (vector: IrValueId) => IrValueId,
    other: () => IrValueId,
  ): IrValueId;
  /**
   * The array that has `vector`, none of whose numbers is the mark of a hole, or what `other` gives for more elements than
   * such an array keeps in its vector.
   */
  arrayOf(builder: IrFunctionBuilder, vector: IrValueId, other: () => IrValueId): IrValueId;
}
