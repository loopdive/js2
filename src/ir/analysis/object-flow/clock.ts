// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) When code can run first: while which statement at the top of the file. A `var` there holds undefined only for
// code that can run before its own statement has.
import type ts from "typescript";
import { isInside } from "./contexts.js";

export const BEFORE_THE_FILE = -1;
export const AFTER_THE_FILE = Number.POSITIVE_INFINITY;

export class Clock {
  /** The position of the statement at the top of the file that runs. */
  #now = BEFORE_THE_FILE;

  get now(): number {
    return this.#now;
  }

  at<T>(moment: number, run: () => T): T {
    const outer = this.#now;
    this.#now = moment;
    const result = run();
    this.#now = outer;
    return result;
  }

  /** Whether the code at `read` can run before `declaration`, a `var` in a statement of its own, has stored its value. */
  isBefore(declaration: ts.VariableDeclaration, read: ts.Node): boolean {
    const statement = declaration.parent.parent;
    if (this.#now !== statement.pos) return this.#now < statement.pos;
    return !(isInside(read, statement) && read.pos >= declaration.end);
  }
}
