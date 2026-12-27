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
import { PackedCode } from "../wasm/physical/packed-code.js";
import type { NeutralInstr } from "../wasm/model/neutral-instructions.js";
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

const withOddNumbers = (_key: string, value: unknown): unknown => {
  if (typeof value === "bigint") return { bigint: String(value) };
  if (Object.is(value, -0)) return { number: "-0" };
  return typeof value === "number" && !Number.isFinite(value) ? { number: String(value) } : value;
};
const readOddNumbers = (_key: string, value: { bigint?: string; number?: string } | null): unknown => {
  if (typeof value?.bigint === "string") return BigInt(value.bigint);
  return typeof value?.number === "string" ? Number(value.number) : value;
};

function store({ functions, globals }: NeutralProgram): string {
  const places = new Map<string, number>();
  const placeOf = (instr: NeutralInstr): number => {
    const text = JSON.stringify(instr, withOddNumbers);
    const place = places.get(text) ?? places.size;
    places.set(text, place);
    return place;
  };
  const storeBody = (body: readonly NeutralInstr[]): Stored[] =>
    body.map((instr) => {
      const stored = replaceChildren(instr, (child) => storeBody(child) as NeutralInstr[]);
      return stored === instr ? placeOf(instr) : stored;
    });
  const bodies: Omit<StoredBodies, "plain"> = {
    functions: functions.map(({ locals, body }) => ({ locals: locals.map(({ type }) => type), body: storeBody(body) })),
    globals: globals.map(({ init }) => storeBody(init)),
  };
  return JSON.stringify({ ...bodies, plain: `[${[...places.keys()].join()}]` } satisfies StoredBodies);
}

interface RestoredBodies {
  readonly functions: readonly Pick<NeutralProgram["functions"][number], "locals" | "body">[];
  readonly globals: readonly NeutralInstr[][];
}

function restore(text: string): RestoredBodies {
  const { plain, functions, globals } = JSON.parse(text) as StoredBodies;
  const instructions = JSON.parse(plain, readOddNumbers) as NeutralInstr[];
  const restoreBody = (body: Stored[]): NeutralInstr[] => {
    body.forEach((stored, index) => {
      if (typeof stored === "number") body[index] = instructions[stored]!;
      else walkChildren(stored, restoreBody);
    });
    return body as NeutralInstr[];
  };
  return {
    functions: functions.map(({ locals, body }) => ({
      locals: locals.map((type) => ({ name: "", type })),
      body: restoreBody(body),
    })),
    globals: globals.map(restoreBody),
  };
}

export class LibraryBodies {
  #restored: RestoredBodies | undefined;
  #packed: PackedCode | undefined;
  /** What the linear backend made of them for the last program. */
  readonly kept = new KeptLibrary();

  /** `text`: what a library keeps of them in its file. */
  constructor(readonly text: string) {}

  static of(library: NeutralProgram): LibraryBodies {
    return new LibraryBodies(store(library));
  }

  get #bodies(): RestoredBodies {
    return (this.#restored ??= restore(this.text));
  }

  /** Code that has them, for a program on the library. What the program leaves as it is stays the same objects. */
  code(keepsPositions: boolean): PackedCode {
    if (!this.#packed) {
      this.#packed = new PackedCode(false, "neutral", undefined, true);
      for (const { body } of this.#bodies.functions) this.#packed.pack(body);
    }
    return this.#packed.continued(keepsPositions);
  }

  /** `program` with the bodies of the library it is on, whose entries come first. */
  putInto(program: NeutralProgram): NeutralProgram {
    const { functions, globals } = this.#bodies;
    return {
      ...program,
      functions: program.functions.map((fn, index) => ({ ...fn, ...functions[index] })),
      globals: program.globals.map((global, index) => ({ ...global, init: globals[index] ?? global.init })),
    };
  }
}
