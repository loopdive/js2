// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Decides which loops and functions of a session are worth compiling, and when their compiled code runs. */
import { PythonCompileError } from "../../diagnostics.js";
import { raise } from "../../staged/errors.js";
import type { LoopWatch, Skipped, Tier } from "../../staged/evaluator.js";
import type { Scope } from "../../staged/scope.js";
import { type FunctionObject, int, type ListObject, type Value } from "../../staged/values.js";
import type { Node, StatementOf } from "../../syntax.js";
import { callEntry, End, loopEntry, type Source } from "./entries.js";
import { Mismatch, Unfit } from "./unfit.js";
import { type Compile, Failed, Interrupted, type Run, Unit } from "./unit.js";
import type { Entry, Values } from "./unit-code.js";
import type { Dependencies } from "./dependencies.js";

export interface TierHost {
  readonly compile: Compile;
  /** Whether somebody wants the command that runs to stop. Asking takes this back. */
  isInterrupted(): boolean;
  /** Told about each piece of code that is compiled, or why it is not. */
  note?(code: Node, reason?: string): void;
  /** Compile everything that runs twice, however short: to test it. */
  readonly isEager?: boolean;
}

/** How long the compiler takes for a loop, in milliseconds, as long as no loop has shown it. */
const COMPILE_TIME = 60;
/** The same for calls, the outermost of which can still run. */
const HOT_CALLS = 2000;
/** For values of other types the code is compiled again, but not for ever. */
const MOST_UNITS = 3;
const MOST_COMPILED = 12;
const MOST_FAILURES = 3;
/** Compiled code that has lost so many milliseconds against the interpreter is given up. */
const MOST_LOST = 30;
/** The first parts are small, so their values cost more than they save. */
const MOST_CROSSINGS = 5;
/** How long some passes should take, so that a command can be stopped and an exception costs little, in milliseconds. */
const PART_TIME = 50;
/** How often the values may take their way for a part of that time. */
const CROSSING_SHARE = 10;
const FIRST_PASSES = 64;
const MOST_GROWTH = 64;
/** After an exception the part is tried again in so many pieces. */
const PIECES = 16;
/** The interpreter runs so many passes before anything is decided again. */
const STEP = 16;

interface Speed {
  compileTime: number;
}

/** A loop or a function, with what is known about its speed. */
class Site {
  /** By the interpreter, in milliseconds. */
  spent = 0;
  /** Passes or calls in that time. */
  timed = 0;
  calls = 0;
  /** The time of a call counts for the outermost only. */
  isTimed = false;
  isOff = false;
  crossing = 0;
  /** How long the last run waited for the compiler. */
  compiling = 0;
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

  get isCompiled(): boolean {
    return this.units.length > 0;
  }

  /** The result of compiled code; undefined if the interpreter has to go on. */
  run(
    entryWith: (dependencies: Dependencies) => Entry,
    values: Values,
    depth: number,
    count: number,
    args: readonly number[],
  ): Run | undefined {
    const began = performance.now();
    const run = this.tried(entryWith, values, depth, args);
    if (!run) return undefined;
    this.failures = 0;
    this.crossing = run.crossing;
    if (this.timed) this.gain += (this.spent / this.timed) * count - (performance.now() - began - this.compiling);
    if (this.gain < -Math.max(MOST_LOST, MOST_CROSSINGS * this.crossing)) this.giveUp("compiled code is slower");
    return run;
  }

  private tried(
    entryWith: (dependencies: Dependencies) => Entry,
    values: Values,
    depth: number,
    args: readonly number[],
  ): Run | undefined {
    this.compiling = 0;
    this.units = this.units.filter(({ isCurrent }) => isCurrent);
    try {
      for (const unit of this.units) {
        try {
          const run = unit.run(values, depth, ...args);
          this.units = [unit, ...this.units.filter((each) => each !== unit)];
          return run;
        } catch (error) {
          if (!(error instanceof Mismatch)) throw error;
        }
      }
      if (this.units.length === MOST_UNITS || this.compiled === MOST_COMPILED) throw new Unfit("too many types");
      return this.compile(entryWith, values).run(values, depth, ...args);
    } catch (error) {
      if (error instanceof Failed) throw error;
      if (error instanceof Unfit || error instanceof Mismatch || error instanceof PythonCompileError)
        this.giveUp(error.message);
      else throw error;
      return undefined;
    }
  }

  private compile(entryWith: (dependencies: Dependencies) => Entry, values: Values): Unit {
    const began = performance.now();
    this.compiled++;
    const unit = new Unit(entryWith, values, this.host.compile, () => this.host.isInterrupted());
    this.units.unshift(unit);
    this.compiling = performance.now() - began;
    this.speed.compileTime = (this.speed.compileTime + this.compiling) / 2;
    this.host.note?.(this.code);
    return unit;
  }

  /** The code raised or met a limit. */
  hasFailed(reason: string): void {
    if (++this.failures === MOST_FAILURES) this.giveUp(reason);
  }

  private giveUp(reason: string): void {
    this.isOff = true;
    this.units = [];
    this.host.note?.(this.code, reason);
  }
}

export class CompilingTier implements Tier {
  private readonly sites = new WeakMap<object, Site>();
  /** Code that has already taken as long as the compiler would take is likely to go on. */
  private readonly speed: Speed = { compileTime: COMPILE_TIME };

  constructor(private readonly host: TierHost) {}

  private site(key: object, code: Node): Site {
    let site = this.sites.get(key);
    if (!site) this.sites.set(key, (site = new Site(this.host, this.speed, code)));
    return site;
  }

  watch: Tier["watch"] = (at, scope, { items, range }, depth) => {
    const site = this.site(at, at);
    if (site.isOff || scope.module.isLibrary) return undefined;
    const source: Source = range ? { kind: "range", step: range.step } : { kind: items ? "items" : "while" };
    return new Passes(site, at, { scope, items }, source, range, depth);
  };

  call: Tier["call"] = (callee, scope, depth, at, interpret) => {
    const site = this.site(callee.body, callee.definition);
    if (site.isOff || scope.module.isLibrary) return interpret();
    site.calls++;
    if (site.isHot && site.calls > 1) {
      const run = called(site, callee, scope, depth, at);
      if (run) return run.result;
    }
    if (site.isTimed) return interpret();
    site.isTimed = true;
    const began = performance.now();
    try {
      return interpret();
    } finally {
      site.isTimed = false;
      site.spent += performance.now() - began;
      site.timed++;
    }
  };
}

function called(site: Site, callee: FunctionObject, scope: Scope, depth: number, at: Node): Run | undefined {
  try {
    return site.run((dependencies) => callEntry(callee, scope, dependencies), { scope }, depth, 1, []);
  } catch (error) {
    if (error instanceof Interrupted) raise("KeyboardInterrupt", "", at);
    if (!(error instanceof Failed)) throw error;
    site.hasFailed(error.message);
    return undefined;
  }
}

/** The passes of a loop that runs, some of them by compiled code. */
class Passes implements LoopWatch {
  /** The interpreter's passes from `first` on began at `since`. */
  private since = performance.now();
  private first = 0;
  private next: number;
  private spent = 0;
  private size = FIRST_PASSES;

  constructor(
    private readonly site: Site,
    private readonly at: StatementOf<"for" | "while">,
    private readonly values: Values,
    private readonly source: Source,
    private readonly range: { readonly start: number; readonly step: number; readonly length: number } | undefined,
    private readonly depth: number,
  ) {
    this.next = site.patience;
  }

  skip(index: number): Skipped | undefined {
    if (index < this.next) return undefined;
    const { site } = this;
    const time = performance.now() - this.since;
    site.spent += time;
    site.timed += index - this.first;
    this.spent += time;
    const skipped = site.isHot && this.spent >= site.crossing && !site.isOff ? this.compiled(index) : undefined;
    this.first = skipped?.index ?? index;
    this.next = site.isOff ? Infinity : skipped ? this.first : index + site.patience;
    this.since = performance.now();
    return skipped;
  }

  private compiled(index: number): Skipped | undefined {
    const { site, at, values, source, range } = this;
    const entryWith = (dependencies: Dependencies): Entry => loopEntry(at, values.scope, source, dependencies);
    for (; ; this.size = Math.ceil(this.size / PIECES)) {
      const end = Math.min(index + this.size, range?.length ?? Infinity);
      if (end === index) return undefined;
      const args = range ? [range.start + index * range.step, range.start + end * range.step] : [index, end];
      const began = performance.now();
      try {
        const run = site.run(entryWith, values, this.depth, end - index, args);
        if (!run) return undefined;
        const { crossing } = run;
        const wanted = Math.max(PART_TIME, crossing * CROSSING_SHARE);
        const growth = wanted / Math.max(performance.now() - began - site.compiling - crossing, 0.01);
        this.size = Math.ceil(this.size * Math.min(growth, MOST_GROWTH));
        if (run.end === End.passes) return { index: end };
        return {
          index: end,
          over: { end: run.end === End.returned ? { kind: "return", value: run.result } : undefined },
        };
      } catch (error) {
        if (error instanceof Interrupted) raise("KeyboardInterrupt", "", at);
        if (!(error instanceof Failed)) throw error;
        if (this.size > PIECES) continue;
        site.hasFailed(error.message);
        this.size = FIRST_PASSES;
        return undefined;
      }
    }
  }
}
