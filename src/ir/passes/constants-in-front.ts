// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9566, #10010) Computes in front of a loop what stays the same in it, where only the loop computes that. */
import type { SlotFacts } from "../analysis/affine-index.js";
import type { LoopConstant, LoopConstants } from "../analysis/loop-constants.js";
import type { IrLoop } from "../analysis/slot-ssa.js";
import { collectUses, forEachInstrDeep, type IrInstr, type IrInstrIf, type IrValueId } from "../core/nodes.js";
import { renameDirectOperands } from "./inline-small.js";
import type { NewValues } from "./new-values.js";

/** Where new instructions go. */
interface Place {
  readonly out: IrInstr[];
  /** What the values of the loop are called that are computed here. */
  readonly known: Map<IrValueId, IrValueId>;
  /** An arm of a choice computes only what the arm in the loop does. The rest belongs in front of the choice. */
  readonly arm?: { readonly instructions: ReadonlySet<IrInstr>; readonly choice: Place };
}

export class ConstantsInFront {
  readonly #loop: IrLoop;
  readonly #constants: LoopConstants;
  readonly #definitions: SlotFacts["defs"];
  readonly #values: NewValues;
  readonly #places = new Map<IrInstr[], Place>();

  constructor(loop: IrLoop, constants: LoopConstants, definitions: SlotFacts["defs"], values: NewValues) {
    this.#loop = loop;
    this.#constants = constants;
    this.#definitions = definitions;
    this.#values = values;
  }

  /** What `constant` is, for the instructions that follow in `out`. All that the loop expects holds there. */
  valueOf(constant: LoopConstant, out: IrInstr[]): IrValueId {
    if (constant.slot !== undefined)
      return this.#values.define({ kind: "slot.read", slotIndex: constant.slot }, constant.type, this.#loop, out);
    const place = this.#places.get(out) ?? { out, known: new Map() };
    this.#places.set(out, place);
    return this.#computed(constant.value, place);
  }

  #computed(constant: IrValueId, place: Place): IrValueId {
    const value = this.#constants.sourceOf(constant);
    const def = this.#definitions.get(value);
    if (!def || !this.#constants.inside.has(def)) return value;
    if (place.arm && !place.arm.instructions.has(def)) return this.#computed(value, place.arm.choice);
    const before = place.known.get(value);
    if (before !== undefined) return before;
    const result = def.kind === "if" ? this.#chosen(def, place) : this.#repeated(def, place);
    place.known.set(value, result);
    return result;
  }

  #repeated(instr: IrInstr, place: Place): IrValueId {
    const operands = new Map(collectUses(instr).map((operand) => [operand, this.#computed(operand, place)]));
    return this.#values.define(renameDirectOperands(instr, operands), instr.resultType!, this.#loop, place.out);
  }

  #chosen(choice: IrInstrIf, place: Place): IrValueId {
    const cond = this.#computed(choice.cond, place);
    const [then, thenValue] = this.#arm(choice.then, choice.thenValue, place);
    const [otherwise, elseValue] = this.#arm(choice.else, choice.elseValue, place);
    const copy = { kind: "if", cond, then, thenValue, else: otherwise, elseValue } as const;
    return this.#values.define(copy, choice.resultType!, this.#loop, place.out);
  }

  #arm(arm: readonly IrInstr[], value: IrValueId, choice: Place): [IrInstr[], IrValueId] {
    const instructions = new Set<IrInstr>();
    for (const instr of arm) forEachInstrDeep(instr, (nested) => void instructions.add(nested));
    const out: IrInstr[] = [];
    return [out, this.#computed(value, { out, known: new Map(), arm: { instructions, choice } })];
  }
}
