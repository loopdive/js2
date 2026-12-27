// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#ISSUE) Where the functions of a program are in the module: those of its library, the helpers of the backend that these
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
  /** By their index in the program; the ones of the program itself are not there yet while the library is lowered. */
  readonly #places: number[] = [];

  constructor(library: number, functions: number, calls: CallGraph) {
    this.#library = library;
    for (let index = 0; index < library; index++) this.#places.push(index);
    for (let before = -1; before < this.added.size && library; ) {
      before = this.added.size;
      for (let index = library; index < functions; index++)
        if (!this.added.has(index) && calls.callersOf(index).some((caller) => this.isOfLibrary(caller))) {
          this.added.set(index, library + this.added.size);
          this.#places[index] = library + this.added.size - 1;
        }
    }
    this.ofLibrary = [...Array(library).keys(), ...this.added.keys()];
  }

  isOfLibrary(index: number): boolean {
    return index < this.#library || this.added.has(index);
  }
  /** The `rest` follows behind so many helpers. */
  placeRest(rest: readonly number[], helpers: number): void {
    const first = this.#library + this.added.size + helpers;
    rest.forEach((index, position) => (this.#places[index] = first + position));
  }
  of(index: number): number {
    const place = this.#places[index];
    if (place === undefined) throw new Error(`linear backend: library code names function ${index} of the program`);
    return place;
  }
}
