// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10145) Names for the functions and globals of a module that stay when other functions join it. The numbers of a
// module do not: the backend's own globals and functions follow those of the program. A library's functions come first,
// so it has the same names in every program on it.

import type { NativeModule } from "./decode-module.js";

/**
 * (#10912) Ends the name of the version for all that a guess does not fit, in the program and here. No other name has such
 * a `.` here, and none a `$`: that is an operand in the assembler texts of WebAssembly (#11077).
 */
const GENERAL = { given: "$general", kept: ".general" };

/** The name of each function, and for a repeated one how many before it have the same. */
export function stableFunctionNames({ functionTypes, names }: NativeModule): string[] {
  const counts = new Map<string, number>();
  return functionTypes.map((_, index) => {
    const given = names.get(index) ?? "";
    const isGeneral = given.endsWith(GENERAL.given);
    const name =
      (isGeneral ? given.slice(0, -GENERAL.given.length) : given).replace(/[^A-Za-z0-9]+/g, "_").slice(0, 60) +
      (isGeneral ? GENERAL.kept : "");
    const count = counts.get(name) ?? 0;
    counts.set(name, count + 1);
    return `@fn_${name}.${count}`;
  });
}

/** Names a global by its number, for modules whose globals have the same ones. */
export const numberedGlobalNames: Pick<StableGlobalNames, "of" | "usedBy"> = {
  of: (global) => `@global${global}`,
  usedBy: (_user, global) => `@global${global}`,
};

/** Names a global after the first function that uses it. Functions have to ask in their order. */
export class StableGlobalNames {
  readonly #functions: readonly string[];
  readonly #names = new Map<number, string>();
  readonly #counts = new Map<number, number>();

  constructor(functions: readonly string[]) {
    this.#functions = functions;
  }

  usedBy(user: number, global: number): string {
    const known = this.#names.get(global);
    if (known) return known;
    const count = this.#counts.get(user) ?? 0;
    this.#counts.set(user, count + 1);
    const name = `@global${count}.${this.#functions[user]!.slice(1)}`;
    this.#names.set(global, name);
    return name;
  }
  /** The name of a global once all functions have asked. */
  of(global: number): string {
    return this.#names.get(global) ?? `@global${global}`;
  }
}
