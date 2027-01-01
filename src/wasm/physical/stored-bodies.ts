// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { WasmFunction } from "../model/module-records.js";
import type { LoweredInstr } from "../model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { type Packed, PackedCode, unpackModule } from "./packed-code.js";
import { isStored, storeBody } from "./stored-body.js";

/** So many functions go into columns together. A small program has fewer. */
const STORED_TOGETHER = 1024;

const storeList = <F extends Omit<WasmFunction, "body">>(code: PackedCode, list: number, fn: F): F =>
  storeBody(fn, () => code.unpack(list, new Map()));

/**
 * The bodies that a large program has so far, in columns while the others are written. As objects they take ten times
 * the memory, next to all that writing the others needs. Equal parts of a body that is made again, such as block types,
 * are one object.
 */
export class StoredBodies {
  readonly #waiting: WasmFunction<LoweredInstr>[] = [];

  add(fn: WasmFunction<LoweredInstr>): void {
    if (isStored(fn) || this.#waiting.push(fn) < STORED_TOGETHER) return;
    const code = new PackedCode(true, "neutral");
    const lists = this.#waiting.map(({ body }) => code.pack(body));
    code.forgetBodies();
    for (const [at, stored] of this.#waiting.splice(0).entries()) storeList(code, lists[at]!, stored);
  }
}

/** `module` for a step that wants objects: of a large program the bodies stay in columns until one is read. */
export function unpackWhenRead<M extends PhysicalModuleStorage<LoweredInstr>>(module: Packed<M>): M {
  if (module.functions.length < STORED_TOGETHER) return unpackModule(module);
  const { code, ...rest } = module;
  const functions = module.functions.map(({ list, ...head }) => storeList(code, list, head));
  return { ...rest, functions } as unknown as M;
}
