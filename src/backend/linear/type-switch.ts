// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9441) Code that depends on the type of a block: one jump by the type's number. Types with the same code share it.

import type { Instr } from "../../wasm/model/instructions.js";
import type { DeclaredTypes } from "./declared-types.js";
import { i32, op } from "./emit.js";

const keyOf = (code: readonly Instr[]): string =>
  JSON.stringify(code, (_, value: unknown) => (typeof value === "bigint" ? `${value}n` : value));

export class TypeSwitch {
  /** By number: one of the types that have it. */
  readonly #types: ReadonlyMap<number, number>;

  constructor(types: DeclaredTypes) {
    this.#types = new Map(types.objects().map((type) => [types.range(type).first, type]));
  }

  /** `[] -> []`: `codeOf` the type whose number `number` pushes. No other number may come. */
  on(number: readonly Instr[], codeOf: (type: number) => Instr[]): Instr[] {
    const arms: Instr[][] = [];
    const places = new Map<string, number>();
    const armOf = new Map<number, number>();
    for (const [each, type] of this.#types) {
      const code = codeOf(type);
      const key = keyOf(code);
      if (!places.has(key)) places.set(key, arms.push(code) - 1);
      armOf.set(each, places.get(key)!);
    }
    const first = Math.min(...armOf.keys());
    const last = Math.max(...armOf.keys());
    // Arm `n` begins behind the end of the block at depth `n`. The one around them all is the way out.
    const none = arms.length;
    const targets = Array.from({ length: last - first + 1 }, (_, index) => armOf.get(first + index) ?? none);
    const empty = { kind: "empty" } as const;
    let body: Instr[] = [...number, i32(first), op("i32.sub"), { op: "br_table", targets, defaultDepth: none }];
    arms.forEach((code, index) => {
      body = [{ op: "block", blockType: empty, body }, ...code, { op: "br", depth: arms.length - index }];
    });
    return [{ op: "block", blockType: empty, body: [{ op: "block", blockType: empty, body }, op("unreachable")] }];
  }
}
