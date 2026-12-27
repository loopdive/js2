// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10191) The numbers that a part of the runtime keeps in globals of its own. A module gets those its code names.

import type { Instr } from "../../wasm/model/instructions.js";
import { I32, i32, readGlobal, writeGlobal } from "./emit.js";
import type { ModuleSink } from "./module-sink.js";

export class OwnGlobals<Name extends string> {
  readonly #sink: ModuleSink;
  readonly #prefix: string;
  readonly #startOf: (name: Name) => number;
  readonly #indices = new Map<Name, number>();

  constructor(sink: ModuleSink, prefix: string, startOf: (name: Name) => number = () => 0) {
    this.#sink = sink;
    this.#prefix = prefix;
    this.#startOf = startOf;
  }

  #index(name: Name): number {
    let index = this.#indices.get(name);
    if (index === undefined) {
      const init = [i32(this.#startOf(name))];
      index = this.#sink.addGlobal({ name: `__${this.#prefix}_${name}`, type: I32, mutable: true, init });
      this.#indices.set(name, index);
    }
    return index;
  }
  read(name: Name): Instr {
    return readGlobal(this.#index(name));
  }
  write(name: Name): Instr {
    return writeGlobal(this.#index(name));
  }
  /** Those the module has so far. */
  get indices(): ReadonlyMap<Name, number> {
    return this.#indices;
  }
}
