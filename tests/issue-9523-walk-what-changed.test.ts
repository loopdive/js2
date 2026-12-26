// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9523) The type analysis walks code again only where something it has read has changed. Its last round walks all code:
// where that adds something, a place reads what the analysis found without a note of it.
import { describe, expect, it, vi } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { Evaluation } from "../src/ir/analysis/object-flow/evaluation.js";
import { Fact, Growth, Walk } from "../src/ir/analysis/object-flow/facts.js";
import { type Assumptions, knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { programsIn } from "./helpers/type-view-programs.js";

const FILES = [
  "built-ins",
  "calls",
  "everyday",
  "layouts",
  "libraries",
  "methods",
  "numbers",
  "properties",
  "start-up",
] as const;

/** What each round over all code added. */
function addedByFullRounds(source: string, assumptions: Assumptions): number[] {
  const added: number[] = [];
  const { round } = Evaluation.prototype;
  const spy = vi.spyOn(Evaluation.prototype, "round").mockImplementation(function (
    this: Evaluation,
    functions,
    isFull,
  ) {
    const before = this.flow.growth.count;
    round.call(this, functions, isFull);
    if (isFull) added.push(this.flow.growth.count - before);
  });
  const { entryFile, checker } = analyzeMultiSource({ "./source.js": source }, "./source.js", undefined, {
    allowJs: true,
  });
  knownTypes(entryFile, checker, assumptions);
  spy.mockRestore();
  return added;
}

describe("#9523 — the type analysis walks what has changed", () => {
  it("makes the code due that has read a fact, and no other", () => {
    const growth = new Growth();
    const [fact, other] = [new Fact(growth), new Fact(growth)];
    const [first, second, third] = [new Walk(), new Walk(), new Walk()];
    growth.during(first, () => fact.read());
    growth.during(second, () => fact.read());
    growth.during(third, () => other.read());
    fact.changed();
    expect([first, second, third].map(({ isDue }) => isDue)).toEqual([true, true, false]);
    expect(growth.count).toBe(1);
  });

  it("makes code due that changes what it has read before", () => {
    const growth = new Growth();
    const fact = new Fact(growth);
    const walk = new Walk();
    growth.during(walk, () => {
      fact.read();
      fact.changed();
    });
    expect(walk.isDue).toBe(true);
  });

  it("notes that an object without properties was asked for their names", () => {
    const source = `var o = {};
      function A() { return Object.assign({}, o).x; }
      function B() { o.__defineGetter__("x", function () { return 1; }); }
      function run() { A(); B(); }
      run(); run();`;
    expect(addedByFullRounds(source, {})).toEqual([0]);
  });

  it.each(FILES)("misses nothing in the programs of %s.js", (file) => {
    const missed = programsIn(file).flatMap(([name, source]) =>
      [{}, { isCompiled: true }, { isScript: true }].flatMap((assumptions) => {
        const added = addedByFullRounds(source, assumptions);
        return added.length === 1 && added[0] === 0 ? [] : [`${name} ${JSON.stringify(assumptions)}: ${added}`];
      }),
    );
    expect(missed).toEqual([]);
  });
});
