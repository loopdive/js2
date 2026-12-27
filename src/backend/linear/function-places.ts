// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10183) Where the functions of a program are in the module: those of its library, the helpers of the backend that these
// call, the other functions of the program, and the other helpers. So what a library names has the same number in every
// program. Without a library the program's functions keep their indices, and all helpers follow.

import type { CallGraph } from "./call-graph.js";

export class FunctionPlaces {
  readonly #library: number;
  /**
   * The functions that a pass added for code of the library, and their places: they stand behind the program's own.
   * `replaceTailFrames` adds the tail form of a dispatcher.
   */
  readonly added = new Map<number, number>();
  /** The functions of the library's part, in their order. */
  readonly ofLibrary: readonly number[];
  /** By their index: where the functions of the program itself are, once the library is lowered. */
  readonly #rest: number[] = [];

  constructor(library: number, functions: number, calls: CallGraph) {
    this.#library = library;
    const isAdded = (index: number): boolean =>
      !this.isOfLibrary(index) && calls.callersOf(index).some((caller) => this.isOfLibrary(caller));
    // An added function may call another one.
    for (let more = library > 0; more; ) {
      const found = Array.from({ length: functions - library }, (_, position) => library + position).filter(isAdded);
      for (const index of found) this.added.set(index, library + this.added.size);
      more = found.length > 0;
    }
    this.ofLibrary = [...Array(library).keys(), ...this.added.keys()];
  }

  isOfLibrary(index: number): boolean {
    return index < this.#library || this.added.has(index);
  }
  /** The `rest` follows behind so many helpers. */
  placeRest(rest: readonly number[], helpers: number): void {
    const first = this.#library + this.added.size + helpers;
    rest.forEach((index, position) => (this.#rest[index] = first + position));
  }
  of(index: number): number {
    const place = index < this.#library ? index : (this.added.get(index) ?? this.#rest[index]);
    if (place === undefined) throw new Error(`linear backend: library code names function ${index} of the program`);
    return place;
  }
}
