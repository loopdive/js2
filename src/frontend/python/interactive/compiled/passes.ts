// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A loop that runs, with some of its passes done by compiled code. */
import type { Completion } from "../../staged/completions.js";
import type { LoopWatch, Skipped } from "../../staged/evaluator.js";
import type { StatementOf } from "../../syntax.js";
import type { Dependencies } from "./dependencies.js";
import { End, loopEntry, type Source } from "./entries.js";
import type { Site } from "./site.js";
import { Failed, type Run } from "./unit.js";
import type { Entry, Values } from "./unit-code.js";

/** How long some passes should take, so that a command can be stopped and an exception costs little, in milliseconds. */
const PART_TIME = 50;
/** How often the values may take their way for a part of that time. */
const CROSSING_SHARE = 10;
const FIRST_PASSES = 64;
const MOST_GROWTH = 64;
/** After an exception the part is tried again in so many pieces. */
const PIECES = 16;

export class Passes implements LoopWatch {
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
    const skipped = !site.isOff && site.isWorth(this.spent) ? this.compiled(index) : undefined;
    this.first = skipped?.index ?? index;
    this.next = site.isOff ? Infinity : skipped ? this.first : index + site.patience;
    this.since = performance.now();
    return skipped;
  }

  private compiled(index: number): Skipped | undefined {
    const { site, at, values, source, range, depth } = this;
    const entryWith = (dependencies: Dependencies): Entry => loopEntry(at, values.scope, source, dependencies);
    for (; ; this.size = Math.ceil(this.size / PIECES)) {
      const end = Math.min(index + this.size, range?.length ?? Infinity);
      if (end === index) return undefined;
      const args = range
        ? [range.start + index * range.step, range.start + end * range.step, range.step]
        : [index, end, 1];
      const began = performance.now();
      const run = site.run({ source, entryWith, values, depth, count: end - index, args });
      if (!run) return undefined;
      if (run instanceof Failed) {
        if (this.size > PIECES) continue;
        site.hasFailed(run);
        this.size = FIRST_PASSES;
        return undefined;
      }
      const wanted = Math.max(PART_TIME, run.crossing * CROSSING_SHARE);
      const growth = wanted / Math.max(performance.now() - began - run.compiling - run.crossing, 0.01);
      this.size = Math.ceil(this.size * Math.min(growth, MOST_GROWTH));
      if (run.end === End.passes) return { index: end };
      return { index: end, over: { end: completionOf(run) } };
    }
  }
}

/** How the loop ended in `run`. */
function completionOf({ end, result }: Run): Completion {
  if (end === End.returned) return { kind: "return", value: result };
  return end === End.broken ? "break" : undefined;
}
