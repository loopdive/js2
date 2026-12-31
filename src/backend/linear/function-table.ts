// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8405) Functions as values. A function value is its slot in the module's one table. Slot 0 stays empty, so a call
// through null traps. The functions of a type are one interval of slots. The types that a library uses come first (#10160),
// both parts in the order of their type numbers.

import type { Instr } from "../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import { rememberedByCode } from "../../wasm/model/code-answers.js";
import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";
import type { DeclaredTypes } from "./declared-types.js";
import { i32 } from "./emit.js";
import type { FunctionPlaces } from "./function-places.js";
import { type LibraryPart, ROOM, roomFor } from "./library-part.js";

/** The table of a program on a library grows in such steps, so that a check against its size stays the same too. */
const SIZE_STEP = 1024;

/** The functions that some code makes values of, and the type numbers it can ask a function for, those of them included. */
interface FunctionUses {
  readonly values: ReadonlySet<number>;
  readonly numbers: ReadonlySet<number>;
}

/** The functions that `code` makes values of, and the types it asks a value for. */
const namedIn = rememberedByCode((code: readonly NeutralInstr[]) => {
  const functions = new Set<number>();
  const types = new Set<number>();
  walkInstructionDag(code, (instr) => {
    if (instr.op === "function.value") functions.add(instr.function);
    else if (instr.op === "object.is" || instr.op === "object.as") types.add(instr.type);
  });
  return { functions, types };
});

type Code = Pick<PhysicalModuleStorage<NeutralInstr>, "functions" | "globals">;

export interface FunctionValue {
  readonly index: number;
  readonly slot: number;
  /** Its declared type. */
  readonly type: number;
}

export class FunctionTable {
  readonly #program: PhysicalModuleStorage<NeutralInstr>;
  readonly #types: DeclaredTypes;
  /** The function index in every slot that has one. */
  readonly #functions: (number | undefined)[] = [undefined];
  /** By type number: the slots of its functions, with the room behind them. */
  readonly #intervals = new Map<number, { readonly first: number; readonly count: number }>();
  readonly #slots: ReadonlyMap<number, number>;
  readonly #size: number;
  readonly #ofLibrary: FunctionUses;

  /** What the `library` part uses keeps its slots in every program: the functions of the program go to a room behind. */
  constructor(program: PhysicalModuleStorage<NeutralInstr>, types: DeclaredTypes, library: LibraryPart) {
    this.#program = program;
    this.#types = types;
    const { functions, globals } = program;
    const shared = this.#usesIn({
      functions: functions.slice(0, library.functions),
      globals: globals.slice(0, library.globals),
    });
    this.#ofLibrary = shared;
    const { values } = this.#usesIn({
      functions: functions.slice(library.functions),
      globals: globals.slice(library.globals),
    });
    const ofLibrary = this.#byNumber(shared.values);
    const added = this.#byNumber([...values].filter((index) => !shared.values.has(index)));
    for (const number of ascending(shared.numbers)) {
      const own = ofLibrary.get(number) ?? [];
      const others = added.get(number) ?? [];
      this.#place(number, [...own, ...others], own.length + roomFor(others.length, ROOM.functions));
      added.delete(number);
    }
    for (const number of ascending(added.keys())) this.#place(number, added.get(number)!, added.get(number)!.length);
    this.#slots = new Map(this.#functions.flatMap((index, slot) => (index === undefined ? [] : [[index, slot]])));
    const step = shared.numbers.size ? SIZE_STEP : 1;
    this.#size = Math.ceil(this.#functions.length / step) * step;
  }

  #usesIn({ functions, globals }: Code): FunctionUses {
    const values = new Set<number>();
    const numbers = new Set<number>();
    for (const body of [...functions.map((fn) => fn.body), ...globals.map((global) => global.init)]) {
      const named = namedIn(body);
      for (const handle of named.functions) {
        const index = physicalFunctionIndex(this.#program, handle);
        values.add(index);
        numbers.add(this.#number(index));
      }
      for (const type of named.types) if (this.#types.isFunction(type)) numbers.add(this.#types.range(type).first);
    }
    return { values, numbers };
  }

  #place(number: number, functions: readonly number[], count: number): void {
    const first = this.#functions.length;
    this.#intervals.set(number, { first, count });
    functions.forEach((index, position) => (this.#functions[first + position] = index));
    this.#functions.length = first + count;
  }

  #byNumber(functions: Iterable<number>): Map<number, number[]> {
    const groups = new Map<number, number[]>();
    for (const index of ascending(functions)) {
      const number = this.#number(index);
      const group = groups.get(number);
      if (group) group.push(index);
      else groups.set(number, [index]);
    }
    return groups;
  }

  #type(index: number): number {
    return this.#program.functions[index]!.typeIdx;
  }
  #number(index: number): number {
    return this.#types.range(this.#type(index)).first;
  }

  /** The function in a slot. */
  at(slot: number): FunctionValue {
    const index = this.#functions[slot]!;
    return { index, slot, type: this.#type(index) };
  }
  /** The value of a function. */
  value(handle: number): FunctionValue {
    const index = physicalFunctionIndex(this.#program, handle);
    return this.at(this.#slots.get(index)!);
  }
  /** The slots of the functions that are of `type`. */
  slots(type: number): { readonly first: number; readonly count: number } {
    return this.#intervals.get(this.#types.range(type).first) ?? { first: 0, count: 0 };
  }

  /** The slots that the code of the library names. */
  get answers(): readonly unknown[] {
    const { values, numbers } = this.#ofLibrary;
    return [[...values].map((index) => this.#slots.get(index)), [...numbers].map((id) => this.#intervals.get(id))];
  }
  /** The table and its content. Without a function value there is still slot 0: a call through null needs it. */
  resources(places: FunctionPlaces): Pick<PhysicalModuleStorage, "tables" | "elements" | "declaredFuncRefs"> {
    return {
      tables: [{ elementType: "funcref", min: this.#size }],
      elements: this.#segments(places),
      // Only `ref.func` needs a declaration.
      declaredFuncRefs: [],
    };
  }
  #segments(places: FunctionPlaces): PhysicalModuleStorage["elements"] {
    const segments: { tableIdx: number; offset: Instr[]; funcIndices: number[] }[] = [];
    this.#functions.forEach((index, slot) => {
      if (index === undefined) return;
      if (this.#functions[slot - 1] === undefined) segments.push({ tableIdx: 0, offset: [i32(slot)], funcIndices: [] });
      segments.at(-1)!.funcIndices.push(places.of(index));
    });
    return segments;
  }
}

const ascending = (numbers: Iterable<number>): number[] => [...numbers].sort((a, b) => a - b);
