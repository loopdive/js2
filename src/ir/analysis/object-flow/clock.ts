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
import type { Turn } from "./start-up.js";

/** Before any code can see the object that something belongs to. */
export const WITH_THE_OBJECT = Number.NEGATIVE_INFINITY;
export const BEFORE_THE_FILE = -1;
export const AFTER_THE_FILE = Number.POSITIVE_INFINITY;

/** When a statement at the top of the file stores its results: after all that it calls. */
const LAST = 0.75;

export class Clock {
  #now = BEFORE_THE_FILE;
  #stores = AFTER_THE_FILE;
  /** (#9165) The moment at which each file starts. */
  readonly #starts = new Map<ts.SourceFile, number>();
  readonly #storing = new Map<number, ts.Statement>();

  /** `sources` run in this order, and count as one file. (#9859) With `isUnordered`, any code can run at any moment. */
  constructor(
    sources: Iterable<ts.SourceFile>,
    private readonly isUnordered = false,
  ) {
    let start = 0;
    for (const source of sources) {
      this.#starts.set(source, start);
      for (const statement of source.statements) this.#storing.set(start + statement.pos + LAST, statement);
      start += source.end + 1;
    }
  }

  #startOf(statement: ts.Node): number {
    return this.#starts.get(statement.getSourceFile())! + statement.pos;
  }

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

  /** Whether a store at `moment` comes after the code that runs now, and only now. */
  isLater(moment: number): boolean {
    if (this.#stores === AFTER_THE_FILE || moment === AFTER_THE_FILE) return false;
    const [now, then] = [Math.floor(this.#now), Math.floor(moment)];
    // What the statement stores itself can come before the functions that it calls.
    return then > now || (then === now && moment > this.#stores && moment !== now + LAST);
  }

  /** `statement` at the top of the file runs, or a function that it calls. */
  during<T>(statement: ts.Node, run: () => T): T {
    if (this.isUnordered) return this.at(AFTER_THE_FILE, run);
    const start = this.#startOf(statement);
    return this.at(start, run, start + LAST);
  }

  /** The statement at the top of a file that stores at `moment`, itself and not a function that it calls. */
  storingAt(moment: number): ts.Statement | undefined {
    return this.#storing.get(moment);
  }

  /** The statement at the top of the file that runs now calls a function with these steps, as the call of this turn. */
  inOrder<T>(steps: readonly T[], turn: Turn, run: (step: T) => void): void {
    const statement = this.#now;
    const moment = (index: number): number =>
      statement + (LAST * (turn.index + index / (2 * steps.length + 1))) / turn.count;
    steps.forEach((step, index) => this.at(moment(2 * index + 1), () => run(step), moment(2 * index + 2)));
  }

  /** Whether the code at `read` can run before `declaration`, part of a statement at the top of the file, has stored its value. */
  isBefore(declaration: ts.Declaration, read: ts.Node): boolean {
    if (this.isUnordered) return true;
    const statement = topStatementOf(declaration);
    const [now, start] = [Math.floor(this.#now), this.#startOf(statement)];
    if (now !== start) return now < start;
    return !(isInside(read, statement) && read.pos >= declaration.end);
  }
}

/** The statement at the top of the file that `node` is part of. */
export const topStatementOf = (node: ts.Node): ts.Node =>
  api.findAncestor(node, ({ parent }) => api.isSourceFile(parent))!;
