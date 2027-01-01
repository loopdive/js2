// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr } from "../model/instructions.js";
import type { WasmFunction } from "../model/module-records.js";
import { PackedCode } from "./packed-code.js";

/** So many functions go into columns together. A small program has fewer. */
const STORED_TOGETHER = 1024;

/**
 * The bodies that a large program has so far, in columns while the others are written. As objects they take ten times
 * the memory, next to all that writing the others needs. The first read of a `body` makes objects of it again, of which
 * equal parts, such as block types, are one object.
 */
export class StoredBodies {
  readonly #waiting: WasmFunction[] = [];

  add(fn: WasmFunction): void {
    if (this.#waiting.push(fn) < STORED_TOGETHER) return;
    const code = new PackedCode(true, "neutral");
    const lists = this.#waiting.map(({ body }) => code.pack(body));
    code.forgetBodies();
    for (const [at, stored] of this.#waiting.splice(0).entries()) readFrom(code, lists[at]!, stored);
  }
}

/** How each stored body is made from the columns. */
const makers = new WeakMap<WasmFunction, () => Instr[]>();
/** The body of `fn` for one look. Of a stored body the caller gets objects of its own, and it stays stored. */
export const lookAtBody = (fn: WasmFunction): readonly Instr[] => makers.get(fn)?.() ?? fn.body;

const OWN = { enumerable: true, configurable: true };

function readFrom(code: PackedCode, list: number, fn: WasmFunction): void {
  const make = () => code.unpack(list, new Map());
  const settle = (value: Instr[]): Instr[] => {
    makers.delete(fn);
    Object.defineProperty(fn, "body", { value, writable: true, ...OWN });
    return value;
  };
  makers.set(fn, make);
  Object.defineProperty(fn, "body", { get: () => settle(make()), set: settle, ...OWN });
}
