// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8869, #9067) Runs the functions of the language. A callback can be such a function too, down to one that calls
// itself, so that what one of them calls runs again only where something can have changed.
import { AFTER_THE_FILE } from "../clock.js";
import { Growth } from "../facts.js";
import { join, type Known, UNDEFINED } from "../known.js";
import type { Machine } from "../machine.js";
import { type Arguments, argumentsFrom, Cell } from "../objects.js";
import type { Call } from "./calls.js";

/** What one function gets and gives at one place, over all its calls there. */
class Run {
  readonly #growth = new Growth();
  readonly #self = new Cell(this.#growth);
  readonly #listed: Cell[] = [];
  #more?: Cell;
  /** Whether another function called it at its place, or it called itself. */
  #isCalled = false;
  #cyclic = false;
  isRunning = false;
  /** It was called with values that it has not run with. */
  hasNewInputs = false;
  /** How far the analysis was, and when the code runs, as it ran last. */
  #round = -1;
  #since = AFTER_THE_FILE;

  constructor(readonly result: Cell) {}

  call(self: Known, args: Arguments): void {
    const before = this.#growth.count;
    // Reentering a bound function can prepend arguments on every turn. Keep a finite prefix for this cycle.
    const { listed } = args;
    this.#cyclic ||= this.isRunning;
    const width = this.#cyclic ? this.#listed.length : listed.length;
    const more = listed.length > width ? argumentsFrom(args, width) : args.more;
    const rest = more ? join(more, UNDEFINED) : UNDEFINED;
    while (this.#listed.length < width) {
      const next = new Cell(this.#growth);
      if (this.#isCalled) next.add(this.#more ? join(this.#more, UNDEFINED) : UNDEFINED);
      this.#listed.push(next);
    }
    this.#self.add(self);
    this.#listed.forEach((cell, index) => cell.add(listed[index] ?? rest));
    if (more) (this.#more ??= new Cell(this.#growth)).add(more);
    this.hasNewInputs ||= !this.#isCalled || this.#growth.count !== before;
    this.#isCalled = true;
  }

  /** The same values can give more in a later round. */
  isDue({ growth, clock }: Machine): boolean {
    if (!this.#isCalled) return false;
    return this.hasNewInputs || this.#round !== growth.round || clock.now < this.#since;
  }

  /** What it runs with now. */
  start({ growth, clock }: Machine): Pick<Call, "self" | "args"> {
    this.hasNewInputs = false;
    this.#round = growth.round;
    this.#since = Math.min(this.#since, clock.now);
    return { self: this.#self, args: { listed: this.#listed, more: this.#more } };
  }
}

export class Runs {
  readonly #runs = new Map<Cell, Run>();
  #isNested = false;

  constructor(private readonly machine: Machine) {}

  /** What the function `path` gives for the call, which `run` finds out. */
  run(path: string, call: Call, run: (call: Call) => Known): Known {
    return this.runAt(this.machine.cellAt(call.at, `run ${path}`), call, run);
  }

  /** A bound function has its own result cell, chosen when it is made. */
  runAt(cell: Cell, call: Call, run: (call: Call) => Known): Known {
    if (!this.#runs.has(cell)) this.#runs.set(cell, new Run(cell));
    const own = this.#runs.get(cell)!;
    if (this.#isNested) {
      own.call(call.self, call.args);
      if (!own.isRunning && own.isDue(this.machine)) this.#settle(own, call, run);
      return own.result;
    }
    this.#isNested = own.isRunning = true;
    const result = run(call);
    if (own.isDue(this.machine)) this.#settle(own, call, run);
    this.#isNested = own.isRunning = false;
    return join(result, own.result);
  }

  /** Runs it with all that it was called with, until it does not call itself with more. */
  #settle(own: Run, call: Call, run: (call: Call) => Known): void {
    own.isRunning = true;
    do own.result.add(run({ ...call, ...own.start(this.machine) }));
    while (own.hasNewInputs);
    own.isRunning = false;
  }
}
