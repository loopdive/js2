// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The globals of the program, and how code reads them. An immutable one is its value. (#10742) So is one that nothing
// writes any more when the start has run: most top-level names of a program, its prototypes and its literals.

import { constant } from "../../wasm/model/constants.js";
import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { GlobalDef } from "../../wasm/model/module-records.js";
import type { DeclaredTypes } from "./declared-types.js";
import { readGlobal } from "./emit.js";
import type { Evaluated } from "./evaluated-startup.js";
import type { Known } from "./known.js";
import type { StaticImage } from "./static-image.js";

export interface ProgramGlobal {
  readonly type: ValType;
  /** Whether something may still write it. */
  readonly mutable: boolean;
  readonly known?: Known;
  readonly initial: number | bigint;
  /** Reads the global, or is the value that it keeps. */
  readonly read: Instr;
  readonly index: number;
}

/** The variables of the program that can refer to an object which moves or goes. */
export type Roots = Pick<ProgramGlobals, "roots">;

export class ProgramGlobals {
  readonly all: readonly ProgramGlobal[];
  readonly definitions: readonly GlobalDef[];
  readonly #types: DeclaredTypes;
  /** By position, the value of each global that nothing writes any more. */
  readonly #settled = new Map<number, Instr>();

  /** `values` are what they start with. The place of a global in the module may only be known later. */
  constructor(
    globals: readonly Omit<GlobalDef, "init">[],
    values: readonly ReturnType<StaticImage["global"]>[],
    types: DeclaredTypes,
    placeOf: (position: number) => number,
  ) {
    this.#types = types;
    const settled = this.#settled;
    this.definitions = globals.map(({ name, type, mutable }, position) => {
      const init = constant(values[position]!);
      if (!mutable) settled.set(position, init);
      return { name, type: types.carrier(type), mutable, init: [init] };
    });
    this.all = globals.map(({ type, mutable }, position) => {
      const { sourceType, value: initial } = values[position]!;
      return {
        type,
        // Fields may change, but an immutable binding still names the same allocation.
        ...(!mutable && sourceType.kind === "ref" && { known: { type: sourceType.typeIdx, nonNull: true } }),
        initial,
        get mutable() {
          return !settled.has(position);
        },
        get index() {
          return placeOf(position);
        },
        get read() {
          return settled.get(position) ?? readGlobal(this.index);
        },
      };
    });
  }

  /** The program goes on from there, and only what is `written` changes. */
  settle({ state, written }: Evaluated): void {
    this.all.forEach(({ index, mutable, type }, position) => {
      if (mutable && !written.has(index))
        this.#settled.set(position, constant({ type: this.#types.carrier(type), value: state.globals.get(index)! }));
    });
  }

  get roots(): ProgramGlobal[] {
    return this.all.filter(({ mutable, type }) => mutable && this.#types.isReference(type));
  }
}
