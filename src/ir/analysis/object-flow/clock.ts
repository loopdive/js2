// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8944) When code can run first: while which statement at the top of the file. A `var` there holds undefined only for
// code that can run before its own statement has.
//
// (#9083) A moment is the position of the statement, which is an integer, plus a fraction: a function that the statement
// calls runs its own statements one after the other between the start of the statement and what the statement stores.
import type ts from "typescript";
import { ts as api } from "../../../ts-api.js";
import { isInside } from "../loop-shape.js";

export const BEFORE_THE_FILE = -1;
export const AFTER_THE_FILE = Number.POSITIVE_INFINITY;

/** When a statement at the top of the file stores its results: after all that it calls. */
const LAST = 0.75;

export class Clock {
  #now = BEFORE_THE_FILE;
  #stores = AFTER_THE_FILE;

  get now(): number {
    return this.#now;
  }

  /** The moment by which the code has stored what it stores: after the file for a function that can run again. */
  get stores(): number {
    return this.#stores;
  }

  /** The code can run at `moment` for the first time. Where it runs only then, `stores` is when it is done. */
  at<T>(moment: number, run: () => T, stores = AFTER_THE_FILE): T {
    const outer = [this.#now, this.#stores] as const;
    [this.#now, this.#stores] = [moment, stores];
    const result = run();
    [this.#now, this.#stores] = outer;
    return result;
  }

  /** Whether a store at `moment` belongs to a later statement than the one whose code runs now, and only now. */
  isLater(moment: number): boolean {
    const isOver = this.#stores !== AFTER_THE_FILE && moment !== AFTER_THE_FILE;
    return isOver && Math.floor(moment) > Math.floor(this.#now);
  }

  /** `statement` at the top of the file runs, or a function that it calls. */
  during<T>(statement: ts.Node, run: () => T): T {
    return this.at(statement.pos, run, statement.pos + LAST);
  }

  /** The statement at the top of the file that runs now calls a function with these steps, and no other function. */
  inOrder<T>(steps: readonly T[], run: (step: T) => void): void {
    const statement = this.#now;
    const moment = (index: number): number => statement + (LAST * index) / (2 * steps.length + 1);
    steps.forEach((step, index) => this.at(moment(2 * index + 1), () => run(step), moment(2 * index + 2)));
  }

  /** Whether the code at `read` can run before `declaration`, a `var` of a statement at the top of the file, has stored its value. */
  isBefore(declaration: ts.VariableDeclaration, read: ts.Node): boolean {
    const statement = topStatementOf(declaration);
    const now = Math.floor(this.#now);
    if (now !== statement.pos) return now < statement.pos;
    return !(isInside(read, statement) && read.pos >= declaration.end);
  }
}

/** The statement at the top of the file that `node` is part of. */
export const topStatementOf = (node: ts.Node): ts.Node =>
  api.findAncestor(node, ({ parent }) => api.isSourceFile(parent))!;
