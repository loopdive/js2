// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9110, #10016) What a loop computes, computed once more at another place, where its slots may hold something else. */
import type { IrDefinitions } from "../analysis/value-ranges.js";
import { mapDirectUses } from "../core/instruction-fields.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { NewValues } from "./new-values.js";

export class RecomputedValues {
  readonly #copies = new Map<IrValueId, IrValueId>();

  /** `computed` has the definitions to copy. Every other value is there already. */
  constructor(
    private readonly computed: IrDefinitions,
    private readonly added: NewValues,
  ) {}

  /** `value`, which `out` computes where nothing in front of it did. */
  of(value: IrValueId, out: IrInstr[]): IrValueId {
    const def = this.computed.get(value);
    if (!def) return value;
    let copy = this.#copies.get(value);
    if (copy === undefined) {
      copy = this.added.define(
        mapDirectUses(def, (operand) => this.of(operand, out)),
        def.resultType!,
        def,
        out,
      );
      this.#copies.set(value, copy);
    }
    return copy;
  }
}
