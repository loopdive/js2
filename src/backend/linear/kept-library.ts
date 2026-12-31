// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10183) The finished functions of a compiled library, handed from one program on it to the next. A library with
// Temporal and Intl has 7,000 functions, a test on it a hundred. The code of a library names nothing of the program
// (`library-part.ts`), but the backend finds out some things about all of a program, such as who writes a field. The
// functions go to a program only if it would get the same ones, down to each number in them.

import { replaceChildren } from "../../wasm/model/instruction-walk.js";
import { type MoveNeutralIndex, movedInstruction } from "../../wasm/model/moved-indices.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import { PackedCode } from "../../wasm/physical/packed-code.js";
import type { FuncTypeDef, GlobalDef, WasmFunction } from "../../wasm/model/module-records.js";
import type { LoopFields, WriterAnswers } from "./loop-fields.js";
import { type StoredFacts, storedFacts } from "./stored-facts.js";
import type { TagAnswers, TypeTests } from "./type-tests.js";

/** A lowered function, and what it alone added to the module: globals of its loops, and function types. */
export interface KeptFunction {
  readonly lowered: WasmFunction;
  readonly globals: readonly GlobalDef[];
  readonly types: readonly FuncTypeDef[];
}

/** The library's part of a program, before it is lowered. */
export interface LibrarySource {
  /** Its functions, those that a pass added for it last. */
  readonly functions: readonly WasmFunction<NeutralInstr>[];
  /** Where a function that its code calls is among these. */
  readonly placeOf: ReadonlyMap<number, number>;
  /** What the backend found out about them. */
  readonly answers: string;
}

interface Kept extends LibrarySource {
  /** What only some code asks, with the answers it got. */
  readonly tags: TagAnswers;
  readonly writers: WriterAnswers;
  /** Nothing for a function that shares more with others: each program lowers it itself. */
  readonly lowered: readonly (KeptFunction | undefined)[];
}

/** The module that gets the functions, by their places. */
export interface LibraryTarget {
  lower(place: number): KeptFunction & {
    /** It was the first to ask for something that all code shares and that each program writes itself. */
    readonly isShared: boolean;
  };
  /** Adds what the function added to the module that it was lowered for. */
  take(fn: KeptFunction): void;
}

/** A library whose functions were lowered before this process, without their code. */
export interface StoredLibrary {
  readonly answers: string;
  readonly tags: readonly (readonly [number, boolean])[];
  readonly writers: WriterAnswers;
  /** By place: what the function alone added to the module, or null for one that each program lowers itself. */
  readonly added: readonly (KeptFunction | null)[];
  readonly functions: readonly (Omit<WasmFunction<NeutralInstr>, "body"> & {
    readonly body?: NeutralInstr[];
    readonly facts?: StoredFacts;
  })[];
}

/** What is left of the last program on a library. */
export class KeptLibrary {
  #kept: Kept | undefined;
  readonly isStored: boolean = false;

  /** `hasCode`: whether programs need the code of a function, by its place. */
  store(hasCode: (place: number) => boolean, resolve: (handle: number) => number): StoredLibrary {
    const { answers, tags, writers, functions, lowered, placeOf } = this.#kept!;
    const place = (handle: number): number => placeOf.get(resolve(handle)) ?? resolve(handle);
    return {
      answers,
      tags: [...tags],
      writers,
      added: lowered.map((fn) =>
        fn ? { ...fn, lowered: { ...fn.lowered, locals: [], body: [{ op: "unreachable" } as const] } } : null,
      ),
      functions: functions.map(({ body, ...fn }, at) => ({
        ...fn,
        ...(!lowered[at] || hasCode(at)
          ? { body: movedCode(body, (kind, index) => (kind === "function" ? place(index) : index)) }
          : { facts: storedFacts(body, place) }),
      })),
    };
  }
  static of({ answers, tags, writers, added }: StoredLibrary): KeptLibrary {
    const kept = new KeptLibrary();
    const lowered = added.map((fn): KeptFunction | undefined => fn ?? undefined);
    kept.#kept = { answers, tags: new Map(tags), writers, lowered, functions: [], placeOf: new Map() };
    (kept as { isStored: boolean }).isStored = true;
    return kept;
  }
  /** The functions that a second program got, packed once. */
  #code: PackedCode | undefined;

  /** The functions of `source` for `target`, from the last program where they fit. */
  functions(source: LibrarySource, tests: TypeTests, fields: LoopFields, target: LibraryTarget): WasmFunction[] {
    const before = this.#for(source, tests, fields);
    if (before) {
      this.#code ??= packedOnce(before);
      return before.map((fn, place) => {
        if (!fn) return target.lower(place).lowered;
        target.take(fn);
        return fn.lowered;
      });
    }
    this.#code = undefined;
    const made = source.functions.map((_, place) => target.lower(place));
    const lowered = made.map((fn) => (fn.isShared ? undefined : fn));
    this.#kept = { ...source, lowered, tags: tests.answers, writers: fields.answers };
    return made.map((fn) => fn.lowered);
  }

  /** For the bodies of a program that was just lowered: code that has those of the functions it got from the last one. */
  code(keepsPositions: boolean): PackedCode {
    return this.#code?.continued(keepsPositions) ?? new PackedCode(keepsPositions);
  }

  /** By the places of the functions; nothing where `source` would not become the same. */
  #for(source: LibrarySource, tests: TypeTests, fields: LoopFields): Kept["lowered"] | undefined {
    const kept = this.#kept;
    if (process.env.LOGK && kept)
      console.log(
        "answers",
        kept.answers === source.answers,
        tests.agrees(kept.tags),
        fields.agrees(kept.writers),
        kept.lowered.length,
        source.functions.length,
        firstDiff(kept.answers, source.answers),
      );
    if (kept?.answers !== source.answers || !tests.agrees(kept.tags) || !fields.agrees(kept.writers)) return undefined;
    return this.isStored || isSameSource(kept, source) ? kept.lowered : undefined;
  }
}

function packedOnce(functions: Kept["lowered"]): PackedCode {
  const code = new PackedCode(false);
  for (const fn of functions) if (fn) code.pack(fn.lowered.body);
  return code;
}

/** Passes before the backend write some functions anew for each program, with the same content. */
function isSameSource(left: LibrarySource, right: LibrarySource): boolean {
  // A function that was not added is of the library itself and has its index as its place.
  const placeIn = ({ placeOf }: LibrarySource, index: number): number => placeOf.get(index) ?? index;
  const isSame = (a: unknown, b: unknown): boolean => {
    if (Object.is(a, b)) return true;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => {
        const [x, y] = [a[key as keyof typeof a], b[key as keyof typeof b]];
        return key === "funcIdx" ? placeIn(left, x) === placeIn(right, y) : key in b && isSame(x, y);
      })
    );
  };
  return isSame(left.functions, right.functions);
}

const firstDiff = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  return i === a.length ? "" : a.slice(Math.max(0, i - 60), i + 60) + " <> " + b.slice(Math.max(0, i - 60), i + 60);
};

export const movedCode = (body: readonly NeutralInstr[], move: MoveNeutralIndex): NeutralInstr[] =>
  body.map(
    (instr) =>
      replaceChildren(
        movedInstruction(instr, move),
        (child) => movedCode(child as NeutralInstr[], move) as never,
      ) as NeutralInstr,
  );
