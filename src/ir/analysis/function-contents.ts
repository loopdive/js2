// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9391) What one function holds, read once. The steps that plan a whole program ask every function which callables it
// names and which operations it has. They ask this instead of walking over the body again.

import { preparedValidationEnabled } from "../../shared/contracts/prepared-validation.js";
import { forEachInstrDeep, type IrFunction, type IrInstr } from "../core/nodes.js";
import type { IrFuncRef } from "../core/value-references.js";
import { ByFunction } from "./function-answers.js";

type IrInstrOf<K extends IrInstr["kind"]> = Extract<IrInstr, { readonly kind: K }>;

/** A direct call, or the function that a new closure runs. */
export interface CallableUse {
  readonly instr: IrInstrOf<"call" | "closure.new">;
  readonly ref: IrFuncRef;
  /** The block or semantic async state it is in, and its place there, nested instructions counted. */
  readonly region: string;
  readonly ordinal: number;
  /** Only block roots have an editable position. Nested calls still participate in recursion. */
  readonly blockIdx: number | undefined;
  readonly instrIdx: number | undefined;
}

export interface FunctionContents {
  readonly callables: readonly CallableUse[];
  /** Number of block instructions, including nested buffers and excluding async states. */
  readonly blockSize: number;
  /** In program order: nested ones and those of the semantic async states included. */
  ofKind<K extends IrInstr["kind"]>(kind: K): readonly IrInstrOf<K>[];
}

class Contents implements FunctionContents {
  readonly callables: CallableUse[] = [];
  readonly #kinds = new Map<IrInstr["kind"], IrInstr[]>();

  readonly blockSize: number;

  constructor(fn: IrFunction) {
    let size = 0;
    fn.blocks.forEach((block, index) => {
      size += this.#read(`block:${index}`, block.instrs, index);
    });
    this.blockSize = size;
    for (const { id, body } of fn.asyncPlan?.states ?? []) this.#read(`state:${id}`, body);
  }

  ofKind<K extends IrInstr["kind"]>(kind: K): readonly IrInstrOf<K>[] {
    return (this.#kinds.get(kind) ?? []) as unknown as readonly IrInstrOf<K>[];
  }

  equals(other: Contents): boolean {
    return (
      this.blockSize === other.blockSize &&
      this.callables.length === other.callables.length &&
      this.callables.every(({ ref, region, ordinal, instrIdx }, index) => {
        const use = other.callables[index]!;
        return ref === use.ref && region === use.region && ordinal === use.ordinal && instrIdx === use.instrIdx;
      }) &&
      this.#kinds.size === other.#kinds.size &&
      [...this.#kinds].every(([kind, instrs]) => {
        const others = other.ofKind(kind);
        return instrs.length === others.length && instrs.every((instr, index) => instr === others[index]);
      })
    );
  }

  #read(region: string, body: readonly IrInstr[], blockIdx?: number): number {
    let ordinal = 0;
    for (let index = 0; index < body.length; index++) {
      const root = body[index]!;
      forEachInstrDeep(root, (instr) => {
        const sameKind = this.#kinds.get(instr.kind);
        if (sameKind) sameKind.push(instr);
        else this.#kinds.set(instr.kind, [instr]);
        if (instr.kind === "call" || instr.kind === "closure.new") {
          const ref = instr.kind === "call" ? instr.target : instr.liftedFunc;
          const instrIdx = blockIdx !== undefined && instr === root ? index : undefined;
          this.callables.push({ instr, ref, region, ordinal, blockIdx, instrIdx });
        }
        ordinal++;
      });
    }
    return ordinal;
  }
}

// A pass answers a new function where it changes one, as for `dominanceOf`: a changed function is another key.
const known = new ByFunction<Contents>();

export function functionContents(fn: IrFunction): FunctionContents {
  const before = known.get(fn);
  if (before && !preparedValidationEnabled()) return before;
  const contents = new Contents(fn);
  if (before && !before.equals(contents)) throw new Error(`function contents: ${fn.name} changed in place`);
  known.set(fn, contents);
  return contents;
}
