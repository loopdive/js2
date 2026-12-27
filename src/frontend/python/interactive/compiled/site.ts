// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A loop or a function of a session: whether to compile it, and the code compiled for it so far. */
import { PythonCompileError } from "../../diagnostics.js";
import type { Node } from "../../syntax.js";
import type { Dependencies } from "./dependencies.js";
import type { Source } from "./entries.js";
import { Mismatch, Unfit } from "./unfit.js";
import { type Compile, Failed, Interrupted, type Run, Unit } from "./unit.js";
import type { Entry, Values } from "./unit-code.js";

export interface TierHost {
  readonly compile: Compile;
  /** Whether the command that runs has to stop. The interpreter ends it, at the next place where it asks. */
  isInterrupted(): boolean;
  /** Told about each piece of code that is compiled, or why it is not. */
  note?(code: Node, reason?: string): void;
  /** Compile everything that runs twice, however short: to test it. */
  readonly isEager?: boolean;
  /** When fewer calls than this can still be nested, the stack gets short for the interpreter: compiled ones take less. */
  readonly fewCalls: number;
}

/** A function is hot after so many calls, the outermost of which can still run. */
const HOT_CALLS = 2000;
/** For values of other types the code is compiled again, but not for ever. */
const MOST_UNITS = 3;
const MOST_COMPILED = 12;
const MOST_FAILURES = 3;
/** Compiled code that has lost so many milliseconds against the interpreter is given up. */
const MOST_LOST = 30;
/** The first parts are small, so their values cost more than they save. */
const MOST_CROSSINGS = 5;
/** The interpreter runs so many passes before anything is decided again. */
const STEP = 16;

/** What all sites learn about the compiler. */
export interface Speed {
  compileTime: number;
}

/** What compiled code has to do. */
export interface Job {
  /** What the loop goes over. */
  readonly source?: Source;
  entryWith(dependencies: Dependencies): Entry;
  readonly values: Values;
  /** How many calls can still be nested. */
  readonly depth: number;
  /** Passes or calls. */
  readonly count: number;
  readonly args: readonly number[];
}

/** A loop or a function, with what is known about its speed. */
export class Site {
  /** By the interpreter, in milliseconds. */
  spent = 0;
  /** Passes or calls in that time. */
  timed = 0;
  calls = 0;
  /** The time of a call counts for the outermost only. */
  isTimed = false;
  /** Compiled code is not worth it. */
  isOff = false;
  /** There is no compiled code. */
  isRefused = false;
  /** Compiled code has failed below the outermost call, which goes on in the interpreter. */
  isStuck = false;
  /** How long the values took to go in and out of the last run. */
  private crossing = 0;
  private units: Unit[] = [];
  private compiled = 0;
  private failures = 0;
  private gain = 0;

  constructor(
    private readonly host: TierHost,
    private readonly speed: Speed,
    private readonly code: Node,
  ) {}

  /** After how many passes to think about it again. */
  get patience(): number {
    return this.host.isEager ? 1 : STEP;
  }

  /** Whether compiled code is worth its time by now. */
  get isHot(): boolean {
    if (this.host.isEager) return true;
    return this.isCompiled || this.calls > HOT_CALLS || this.spent > this.speed.compileTime;
  }

  /** Whether compiled code can win back what its values cost, in a loop that has run for `spent` milliseconds. */
  isWorth(spent: number): boolean {
    return this.isHot && (this.host.isEager === true || spent >= this.crossing);
  }

  /** Whether this call, of a function that has not returned yet, needs compiled code because the stack gets short. */
  needsStack(depth: number): boolean {
    return this.isTimed && !this.isStuck && depth < this.host.fewCalls;
  }

  private get isCompiled(): boolean {
    return this.units.length > 0;
  }

  /**
   * What compiled code has done; `Failed` if it raised or met a limit. Undefined if the interpreter has to go on: the
   * code does not fit, or the command has to stop.
   */
  run(job: Job): (Run & { readonly compiling: number }) | Failed | undefined {
    const began = performance.now();
    try {
      const { compiling, ...run } = this.tried(job);
      this.failures = 0;
      this.crossing = run.crossing;
      if (this.timed) this.gain += (this.spent / this.timed) * job.count - (performance.now() - began - compiling);
      if (this.gain < -Math.max(MOST_LOST, MOST_CROSSINGS * this.crossing)) this.giveUp("compiled code is slower");
      return { ...run, compiling };
    } catch (error) {
      if (error instanceof Interrupted) return undefined;
      if (error instanceof Failed) return error;
      if (!(error instanceof Unfit || error instanceof Mismatch || error instanceof PythonCompileError)) throw error;
      this.isRefused = true;
      this.units = [];
      this.giveUp(error.message);
      return undefined;
    }
  }

  private tried(job: Job): Run & { readonly compiling: number } {
    const { source, values, depth, args } = job;
    this.units = this.units.filter(({ isCurrent }) => isCurrent);
    for (const unit of this.units) {
      if (unit.source !== source) continue;
      try {
        const run = unit.run(values, depth, args);
        this.units = [unit, ...this.units.filter((each) => each !== unit)];
        return { ...run, compiling: 0 };
      } catch (error) {
        if (!(error instanceof Mismatch)) throw error;
      }
    }
    if (this.units.length === MOST_UNITS || this.compiled === MOST_COMPILED) throw new Unfit("too many types");
    const began = performance.now();
    const unit = this.compile(job);
    const compiling = performance.now() - began;
    this.speed.compileTime = (this.speed.compileTime + compiling) / 2;
    return { ...unit.run(values, depth, args), compiling };
  }

  private compile({ source, entryWith, values }: Job): Unit {
    this.compiled++;
    const unit = new Unit(source, entryWith, values, this.host.compile, () => this.host.isInterrupted());
    this.units.unshift(unit);
    this.host.note?.(this.code);
    return unit;
  }

  /** The code raised or met a limit again. */
  hasFailed({ message }: Failed): void {
    if (++this.failures === MOST_FAILURES) this.giveUp(message);
  }

  private giveUp(reason: string): void {
    this.isOff = true;
    this.host.note?.(this.code, reason);
  }
}
