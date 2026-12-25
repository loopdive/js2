// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9617) Names for the places of a program that can hold a reference. Two operations that may meet the same field name
// the same place, whatever types they see the object as. The elements of a sequence have none: in Acorn and Octane almost
// every sequence is for values of any type, so nothing holds for all of them.

import type { DeclaredTypes } from "./declared-types.js";

export type Place = string;

export class Places {
  readonly #types: DeclaredTypes;

  constructor(types: DeclaredTypes) {
    this.#types = types;
  }

  /** A subtype has the fields of its parent, so a field belongs to the oldest type that has it. */
  field(type: number, field: number): Place {
    const parent = this.#types.parent(type);
    if (parent !== undefined && parent >= 0 && this.#types.record(parent).fields.length > field)
      return this.field(parent, field);
    return `field ${this.#types.range(type).first} ${field}`;
  }
  parameter(fn: number, index: number): Place {
    return `parameter ${fn} ${index}`;
  }
  result(fn: number, index: number): Place {
    return `result ${fn} ${index}`;
  }
  global(index: number): Place {
    return `global ${index}`;
  }
}
