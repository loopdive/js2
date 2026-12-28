// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Which operands of an instruction the two words of a row hold, for `packed-code.ts`. */
import { type OperandKind, operandsOf } from "../model/instruction-operands.js";
import type { Instr } from "../model/instructions.js";
import type { LoweredInstr } from "../model/neutral-instructions.js";
import { isVaried, neutralOperandsOf } from "../model/neutral-operands.js";
import { GC_FORMS } from "./neutral-to-gc.js";
import { opName, opNumber } from "./operation-numbers.js";

/** Whether rows name object operations as such, or as the GC instructions that they are for WasmGC. */
export type CodeForm = "neutral" | "gc";

/** What the row of an operation holds. */
export interface Shape {
  readonly op: LoweredInstr["op"];
  readonly number: number;
  /** Where the instruction, which can be an object operation that is packed in GC form, has the operands. */
  readonly fields: readonly string[];
  /** The kind of the operand that takes both halves of the row. */
  readonly wide?: OperandKind;
  /** Fields that are true or missing. They are bits of the second half. */
  readonly marks: readonly string[];
  /** Fields that no row can hold. */
  readonly apart: readonly string[];
  /** The number of the GC instruction with the same operands, or nothing where they decide which one it is. */
  readonly gc: number | undefined;
}
const NO_FIELDS: readonly string[] = [];
/** Operands that take both halves of a row. */
const WIDE = new Set<OperandKind | undefined>(["i64", "f32", "f64"]);

/** The shapes of one form, by operation and by number. */
export class Shapes {
  readonly #ofOp = new Map<string, Shape>();
  readonly #ofNumber: Shape[] = [];
  readonly #form: CodeForm;
  constructor(form: CodeForm) {
    this.#form = form;
  }

  of(op: LoweredInstr["op"]): Shape {
    let shape = this.#ofOp.get(op);
    if (!shape) this.#ofOp.set(op, (shape = this.#form === "gc" ? this.#gcShape(op) : this.#neutralShape(op)));
    return shape;
  }
  at(number: number): Shape {
    return (this.#ofNumber[number] ??= this.of(opName(number)));
  }

  #gcShape(op: LoweredInstr["op"]): Shape {
    const form = GC_FORMS.get(op);
    if (!form) return shapeOf(op);
    const gc = shapeOf(form.op as Instr["op"]);
    return { ...gc, fields: gc.fields.map((name) => form.fields[name]!) };
  }
  #neutralShape(op: LoweredInstr["op"]): Shape {
    // The operands stand in the order of the GC form, so that `toGcForm` only has to rename the operation.
    const formed = this.#gcShape(op);
    const { fields = formed.fields, marks = NO_FIELDS, apart = NO_FIELDS } = neutralOperandsOf(op) ?? {};
    return { ...formed, op, number: opNumber(op), fields, marks, apart, gc: isVaried(op) ? undefined : formed.number };
  }
}
export const SHAPES = { neutral: new Shapes("neutral"), gc: new Shapes("gc") };

function shapeOf(op: LoweredInstr["op"]): Shape {
  const [number, operands] = [opNumber(op), operandsOf(op)];
  const kind = operands[0]?.kind;
  return {
    op,
    number,
    gc: number,
    fields: operands.map(({ field }) => field),
    wide: WIDE.has(kind) ? kind : undefined,
    marks: NO_FIELDS,
    apart: NO_FIELDS,
  };
}
