// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr, LocalDef, ValType } from "../../wasm/model/instructions.js";
import type { GlobalDef, TypeDef, WasmFunction } from "../../wasm/model/module-records.js";

/** The first index of each kind that a module has free. */
export interface FreeIndices {
  readonly type: number;
  readonly function: number;
  readonly global: number;
  readonly data: number;
}

/** What a pass over a finished module adds to it. */
export class ModuleAdditions {
  readonly types: TypeDef[] = [];
  readonly functions: WasmFunction[] = [];
  readonly globals: GlobalDef[] = [];
  readonly free: FreeIndices;
  readonly #signatures = new Map<string, number>();

  constructor(free: FreeIndices) {
    this.free = free;
  }

  type(type: TypeDef): number {
    return this.free.type + this.types.push(type) - 1;
  }

  global(name: string, type: ValType, init: Instr): number {
    return this.free.global + this.globals.push({ name, type, mutable: true, init: [init] }) - 1;
  }

  function(
    name: string,
    result: ValType | undefined,
    body: Instr[],
    locals: readonly ValType[] = [],
    params: ValType[] = [],
  ): number {
    const results = result ? [result] : [];
    const signature = JSON.stringify([params, results]);
    const typeIdx = this.#signatures.get(signature) ?? this.type({ kind: "func", params, results });
    this.#signatures.set(signature, typeIdx);
    const named = locals.map((type, index): LocalDef => ({ name: `local ${params.length + index}`, type }));
    return this.free.function + this.functions.push({ name, typeIdx, locals: named, body, exported: false }) - 1;
  }
}
