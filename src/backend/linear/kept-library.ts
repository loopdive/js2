// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#ISSUE) The finished functions of a compiled library, handed from one program on it to the next. A library with
// Temporal and Intl has 7,000 functions, a test on it a hundred. The code of a library names nothing of the program
// (`library-part.ts`), but the backend finds out some things about all of a program, such as who writes a field. The
// functions go to a program only if it would get the same ones, down to each number in them.

import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, GlobalDef, WasmFunction } from "../../wasm/model/module-records.js";
import type { LoopFields, WriterAnswers } from "./loop-fields.js";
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

/** What is left of the last program on a library. */
export class KeptLibrary {
  #kept: Kept | undefined;

  /** By the places of the functions; nothing where `source` would not become the same. */
  for(source: LibrarySource, tests: TypeTests, fields: LoopFields): Kept["lowered"] | undefined {
    const kept = this.#kept;
    if (kept?.answers !== source.answers || !tests.agrees(kept.tags) || !fields.agrees(kept.writers)) return undefined;
    return isSameSource(kept, source) ? kept.lowered : undefined;
  }

  keep(source: LibrarySource, tests: TypeTests, fields: LoopFields, lowered: Kept["lowered"]): void {
    this.#kept = { ...source, lowered, tags: tests.answers, writers: fields.answers };
  }
}

/** Passes before the backend write some functions anew for each program, with the same content. */
function isSameSource(left: LibrarySource, right: LibrarySource): boolean {
  const isSame = (a: unknown, b: unknown): boolean => {
    if (Object.is(a, b)) return true;
    if (typeof a !== "object" || typeof b !== "object" || a === null || b === null) return false;
    const keys = Object.keys(a);
    return (
      keys.length === Object.keys(b).length &&
      keys.every((key) => {
        const [x, y] = [a[key as keyof typeof a], b[key as keyof typeof b]];
        return isSame(x, y) || (key === "funcIdx" && isSamePlace(x, y));
      })
    );
  };
  const isSamePlace = (a: number, b: number): boolean => {
    const place = left.placeOf.get(a);
    return place !== undefined && place === right.placeOf.get(b);
  };
  return (
    left.functions.length === right.functions.length &&
    left.functions.every((fn, place) => {
      const other = right.functions[place]!;
      return isSame(fn.body, other.body) && isSame(fn.locals, other.locals);
    })
  );
}
