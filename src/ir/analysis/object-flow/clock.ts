// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) When code can run first: while which statement at the top of the file. A `var` there holds undefined only for
// code that can run before its own statement has.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { isInside } from "../loop-shape.js";

export const BEFORE_THE_FILE = -1;
export const AFTER_THE_FILE = Number.POSITIVE_INFINITY;

export class Clock {
  /** The position of the statement at the top of the file that runs. */
  #now = BEFORE_THE_FILE;
  #isExact = false;

  get now(): number {
    return this.#now;
  }

  /** The code runs at this very moment and never again, unlike a function that can be called later too. */
  get isExact(): boolean {
    return this.#isExact;
  }

  at<T>(moment: number, run: () => T, isExact = false): T {
    const outer = [this.#now, this.#isExact] as const;
    [this.#now, this.#isExact] = [moment, isExact];
    const result = run();
    [this.#now, this.#isExact] = outer;
    return result;
  }

  /** Whether the code at `read` can run before `declaration`, a `var` of a statement at the top of the file, has stored its value. */
  isBefore(declaration: ts.VariableDeclaration, read: ts.Node): boolean {
    const statement = topStatementOf(declaration);
    if (this.#now !== statement.pos) return this.#now < statement.pos;
    return !(isInside(read, statement) && read.pos >= declaration.end);
  }
}

/** The statement at the top of the file that `node` is part of. */
export const topStatementOf = (node: ts.Node): ts.Node =>
  api.findAncestor(node, ({ parent }) => api.isSourceFile(parent))!;
