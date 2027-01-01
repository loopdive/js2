// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9840) The bodies of a compiled library before the step of a backend. Linear memory numbers types, functions and
// addresses over the whole program, so nothing can be appended to a finished module: a program gets these bodies
// instead, and all of it is lowered together.
//
// A library with Temporal and Intl has four million instructions, but only 81,000 different ones without a body of their
// own. Each of those is stored once and is one object in all bodies, which takes a sixth of the memory.

import { KeptLibrary } from "../backend/linear/kept-library.js";
import type { WasmModule } from "../ir/types.js";
import { replaceChildren, walkChildren } from "../wasm/model/instruction-walk.js";
import type { ValType } from "../wasm/model/instructions.js";
import { type MoveNeutralIndex, movedInstruction, movedValueType } from "../wasm/model/moved-indices.js";
import { PackedCode } from "../wasm/physical/packed-code.js";
import type { NeutralInstr } from "../wasm/model/neutral-instructions.js";
import type { LinkerLibrary } from "./linker-library.js";
import type { neutralProgram } from "../wasm/physical/neutral-program.js";

export type NeutralProgram = ReturnType<typeof neutralProgram<WasmModule>>;

/** An instruction with a body, or the place of another one in the list of those. */
type Stored = NeutralInstr | number;
interface StoredBodies {
  /** The instructions without a body, as a text of their own: only they hold numbers that JSON has not. */
  readonly plain: string;
  readonly functions: readonly { readonly locals: readonly ValType[]; readonly body: Stored[] }[];
  readonly globals: readonly Stored[][];
}

export const withOddNumbers = (_key: string, value: unknown): unknown => {
  if (typeof value === "bigint") return { bigint: String(value) };
  if (Object.is(value, -0)) return { number: "-0" };
  return typeof value === "number" && !Number.isFinite(value) ? { number: String(value) } : value;
};
export const readOddNumbers = (_key: string, value: { bigint?: string; number?: string } | null): unknown => {
  if (typeof value?.bigint === "string") return BigInt(value.bigint);
  return typeof value?.number === "string" ? Number(value.number) : value;
};

type Entries = Pick<NeutralProgram, "functions" | "globals">;

/** The bodies of `functions` and `globals` as text. `resolve` answers the plain index of a handle that has none yet. */
export function storeBodies({ functions, globals }: Entries, resolve?: MoveNeutralIndex): string {
  const places = new Map<string, number>();
  const placeOf = (instr: NeutralInstr): number => {
    const text = JSON.stringify(instr, withOddNumbers);
    const place = places.get(text) ?? places.size;
    places.set(text, place);
    return place;
  };
  const storeBody = (body: readonly NeutralInstr[]): Stored[] =>
    body.map((instr) => {
      const own = resolve ? movedInstruction(instr, resolve) : instr;
      const stored = replaceChildren(own, (child) => storeBody(child) as NeutralInstr[]);
      return stored === own ? placeOf(own) : stored;
    });
  const bodies: Omit<StoredBodies, "plain"> = {
    functions: functions.map(({ locals, body }) => ({ locals: locals.map(({ type }) => type), body: storeBody(body) })),
    globals: globals.map(({ init }) => storeBody(init)),
  };
  return JSON.stringify({ ...bodies, plain: `[${[...places.keys()].join()}]` } satisfies StoredBodies);
}

export interface RestoredBodies {
  readonly functions: readonly Pick<NeutralProgram["functions"][number], "locals" | "body">[];
  readonly globals: readonly NeutralInstr[][];
}

/** The bodies that {@link storeBodies} made `text` of, with the indices that `move` gives them. */
export function restoreBodies(text: string, move?: MoveNeutralIndex): RestoredBodies {
  const { plain, functions, globals } = JSON.parse(text) as StoredBodies;
  const moved = (instr: NeutralInstr): NeutralInstr => (move ? movedInstruction(instr, move) : instr);
  const instructions = (JSON.parse(plain, readOddNumbers) as NeutralInstr[]).map(moved);
  const restoreBody = (body: Stored[]): NeutralInstr[] => {
    body.forEach((stored, index) => {
      if (typeof stored === "number") body[index] = instructions[stored]!;
      else {
        walkChildren(stored, restoreBody);
        body[index] = moved(stored);
      }
    });
    return body as NeutralInstr[];
  };
  return {
    functions: functions.map(({ locals, body }) => ({
      locals: locals.map((type) => ({ name: "", type: move ? movedValueType(type, move) : type })),
      body: restoreBody(body),
    })),
    globals: globals.map(restoreBody),
  };
}

export class LibraryBodies {
  #restored: RestoredBodies | undefined;
  #packed: PackedCode | undefined;
  /** What the linear backend made of them for the last program. */
  readonly kept: KeptLibrary;

  /** `text`: what a library keeps of them in its file. `linker`: for a program that the linker adds the library to. */
  constructor(
    readonly text: string,
    readonly linker?: LinkerLibrary,
  ) {
    this.kept = new KeptLibrary(linker?.stored);
  }

  static of(library: NeutralProgram): LibraryBodies {
    return new LibraryBodies(storeBodies(library));
  }

  get #bodies(): RestoredBodies {
    return (this.#restored ??= restoreBodies(this.text));
  }

  /** Code that has them, for a program on the library. What the program leaves as it is stays the same objects. */
  code(keepsPositions: boolean): PackedCode {
    if (!this.#packed) {
      this.#packed = new PackedCode(false, "neutral", undefined, true);
      for (const { body } of this.#bodies.functions) this.#packed.pack(body);
    }
    return this.#packed.continued(keepsPositions);
  }

  /**
   * `program` with the bodies of the library it is on, whose entries come first and have `ownedGlobals` globals. The last
   * of those can be numbers that the library's module got for its host after its bodies were stored (`withHostSlots`).
   */
  putInto(program: NeutralProgram, ownedGlobals: number): NeutralProgram {
    const { functions, globals } = this.#bodies;
    const unstored: NeutralInstr[] = [{ op: "f64.const", value: 0 }];
    return {
      ...program,
      functions: program.functions.map((fn, index) => ({ ...fn, ...functions[index] })),
      globals: program.globals.map((global, index) =>
        index < ownedGlobals ? { ...global, init: globals[index] ?? unstored } : global,
      ),
    };
  }
}
