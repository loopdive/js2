// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9617) Names for the places of a program that can hold a reference. Two operations that may meet the same field or
// element name the same place, whatever types they see the object as.

import type { DeclaredTypes } from "./declared-types.js";

export type Place = string;

export class Places {
  readonly #types: DeclaredTypes;

  constructor(types: DeclaredTypes) {
    this.#types = types;
  }

  /** A subtype has the fields of its parent, so a field belongs to the oldest type that has it. */
  field(type: number, field: number): Place {
    const owner = this.#oldest(type, (parent) => this.#types.record(parent).fields.length > field);
    return `field ${owner} ${field}`;
  }
  element(type: number): Place {
    return `element ${this.#oldest(type, () => true)}`;
  }
  parameter(fn: number, index: number): Place {
    return `parameter ${fn} ${index}`;
  }
  result(fn: number, index: number): Place {
    return `result ${fn} ${index}`;
  }
  /** What a call of a function value passes, and what it gets: the same for all functions of a type. */
  parameterOfType(type: number, index: number): Place {
    return `parameter of type ${this.#types.range(type).first} ${index}`;
  }
  resultOfType(type: number, index: number): Place {
    return `result of type ${this.#types.range(type).first} ${index}`;
  }
  global(index: number): Place {
    return `global ${index}`;
  }

  /** The number of the oldest ancestor of `type` up to which all of them are as `isOne` wants. */
  #oldest(type: number, isOne: (parent: number) => boolean): number {
    const parent = this.#types.parent(type);
    if (parent === undefined || parent < 0 || !isOne(parent)) return this.#types.range(type).first;
    return this.#oldest(parent, isOne);
  }
}
