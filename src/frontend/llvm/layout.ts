// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Where the parts of a type lie in memory, and which numbers it consists of. Addresses have 32 bits. */
import type { NumberKind } from "../rust/mir.js";
import type { LlvmType } from "./syntax.js";

/** A number of a type, `offset` bytes behind its beginning. A truth value is an `u8`. */
export interface Leaf {
  readonly kind: NumberKind;
  readonly bits: number;
  readonly offset: number;
}

export class UnsupportedLlvmError extends Error {}

export const alignedTo = (offset: number, alignment: number): number => Math.ceil(offset / alignment) * alignment;

const INTEGERS: ReadonlyMap<number, NumberKind> = new Map([
  [1, "u8"],
  [8, "u8"],
  [16, "u16"],
  [32, "i32"],
  [64, "i64"],
]);

export class Layout {
  private readonly leaves = new Map<LlvmType, readonly Leaf[]>();

  /** `wide`: the alignment of a number of 64 bits, which differs between the main processor and the GPU. */
  constructor(private readonly wide: 4 | 8) {}

  /** The one that the text form of a module names. */
  static of(text: string): Layout {
    const [, description] = /^target datalayout = "([^"]*)"/m.exec(text) ?? [];
    if (!description?.includes("-p:32:32") && !description?.startsWith("e-p:32:32"))
      throw new UnsupportedLlvmError("addresses of 64 bits: compile with -m32");
    return new Layout(/-i64:64/.test(description) ? 8 : 4);
  }

  sizeOf(type: LlvmType): number {
    switch (type.kind) {
      case "integer":
        return this.numberOf(type).bits === 1 ? 1 : type.bits / 8;
      case "floating":
        return type.bits / 8;
      case "pointer":
        return 4;
      case "array":
      case "vector":
        return type.length * this.sizeOf(type.of);
      case "struct":
        return alignedTo(this.offsets(type.fields, type.packed).end, this.alignmentOf(type));
      default:
        throw new UnsupportedLlvmError(`the size of ${type.kind}`);
    }
  }

  alignmentOf(type: LlvmType): number {
    if (type.kind === "array") return this.alignmentOf(type.of);
    if (type.kind === "struct")
      return type.packed ? 1 : Math.max(1, ...type.fields.map((field) => this.alignmentOf(field)));
    const size = this.sizeOf(type);
    return size === 8 && type.kind !== "vector" ? this.wide : size;
  }

  /** The type of the part `index`, and how far it is behind the beginning. */
  part(type: LlvmType, index: number): { type: LlvmType; offset: number } {
    if (type.kind === "array" || type.kind === "vector") return { type: type.of, offset: index * this.sizeOf(type.of) };
    if (type.kind !== "struct") throw new UnsupportedLlvmError(`a part of ${type.kind}`);
    return { type: type.fields[index]!, offset: this.offsets(type.fields, type.packed).starts[index]! };
  }

  private offsets(fields: readonly LlvmType[], packed: boolean): { starts: number[]; end: number } {
    let end = 0;
    const starts = fields.map((field) => {
      const start = packed ? end : alignedTo(end, this.alignmentOf(field));
      end = start + this.sizeOf(field);
      return start;
    });
    return { starts, end };
  }

  private numberOf(type: LlvmType): Leaf {
    if (type.kind === "pointer") return { kind: "i32", bits: 32, offset: 0 };
    if (type.kind === "integer") {
      const kind = INTEGERS.get(type.bits);
      if (kind) return { kind, bits: type.bits, offset: 0 };
      throw new UnsupportedLlvmError(`an integer of ${type.bits} bits`);
    }
    if (type.kind === "floating" && (type.bits === 32 || type.bits === 64))
      return { kind: type.bits === 32 ? "f32" : "f64", bits: type.bits, offset: 0 };
    throw new UnsupportedLlvmError(
      type.kind === "floating" ? `a float of ${type.bits} bits` : `a value of ${type.kind}`,
    );
  }

  /** The numbers that a value consists of, in the order of their places. */
  leavesOf(type: LlvmType): readonly Leaf[] {
    let found = this.leaves.get(type);
    if (!found) {
      found = this.collectLeaves(type);
      this.leaves.set(type, found);
    }
    return found;
  }

  private collectLeaves(type: LlvmType): Leaf[] {
    if (type.kind === "void") return [];
    const parts = type.kind === "struct" ? type.fields.length : "length" in type ? type.length : undefined;
    if (parts === undefined) return [this.numberOf(type)];
    return Array.from({ length: parts }, (_, index) => {
      const part = this.part(type, index);
      return this.leavesOf(part.type).map((leaf) => ({ ...leaf, offset: leaf.offset + part.offset }));
    }).flat();
  }

  /** Which of the numbers of `type` belong to the part at the end of `path`. */
  leavesAt(type: LlvmType, path: readonly number[]): { first: number; type: LlvmType } {
    let [first, inner] = [0, type];
    for (const index of path) {
      for (let before = 0; before < index; before++) first += this.leavesOf(this.part(inner, before).type).length;
      inner = this.part(inner, index).type;
    }
    return { first, type: inner };
  }
}
