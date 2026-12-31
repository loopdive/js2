// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #4628: `Temporal` is a real object of the running program, and a program's own binding of that name wins over it.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";
import { allAnswers } from "./helpers/both-answers.js";

const thrown = (call: string) =>
  `try { ${call}; } catch (error: any) { return error.name + (error instanceof RangeError); }`;

/** What each body answers. */
const ANSWERS: Record<string, readonly [body: string, answer: string]> = {
  members: [
    "return typeof Temporal + Object.getOwnPropertyNames(Temporal).sort().join();",
    "objectDuration,Instant,Now,PlainDate,PlainDateTime,PlainMonthDay,PlainTime,PlainYearMonth,ZonedDateTime",
  ],
  throughVariable: [
    "const T: any = Temporal; const D = T.PlainDate; return typeof D + String(new D(2020, 3, 4));",
    "function2020-03-04",
  ],
  fromObject: [
    "return Temporal.PlainDate.from({ year: 2020, month: 3, day: 4 }).with({ year: 2021 }).toString();",
    "2021-03-04",
  ],
  addsDuration: [
    'return Temporal.PlainDate.from("2020-03-04").add(Temporal.Duration.from({ days: 1 })).toString();',
    "2020-03-05",
  ],
  hostClock: ['return Temporal.Now.plainDateISO("UTC").toString();', "2020-03-04"],
  tag: ["return Object.prototype.toString.call(new Temporal.PlainDate(2020, 3, 4));", "[object Temporal.PlainDate]"],
  noPrimitive: [thrown('"" + (new Temporal.PlainDate(2020, 3, 4) as any)'), "TypeErrorfalse"],
  monthOutOfRange: [thrown("new Temporal.PlainDate(2020, 13, 4)"), "RangeErrortrue"],
  emptyObject: [thrown("Temporal.PlainDate.from({} as any)"), "TypeErrorfalse"],
};

describe("#4628 Temporal", () => {
  it("is a real object whose classes work", async () => {
    const source = Object.entries(ANSWERS).map(([name, [body]]) => `export function ${name}(): any { ${body} }`);
    const result = await compile(source.join("\n"), { fileName: "issue-4628.ts", skipSemanticDiagnostics: true });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
    const clock = { env: { __date_now: () => Date.UTC(2020, 2, 4) } };
    const { instance } = await WebAssembly.instantiate(result.binary, clock);
    const exports = wrapCompiledExports(result, instance);
    expect(Object.keys(ANSWERS).map((name) => [name, exports[name]!()])).toEqual(
      Object.entries(ANSWERS).map(([name, [, expected]]) => [name, expected]),
    );
  }, 300_000);

  it("is the program's own where that declares one", async () => {
    const { js2, node } = await allAnswers(`
      class PlainDate { year: number; constructor(year: number) { this.year = year; } static from(text: string) { return "own:" + text; } }
      const Temporal = { PlainDate, Now: { plainDateISO: () => "today" } };
      export function from(): string { return Temporal.PlainDate.from("x"); }
      export function now(): string { return Temporal.Now.plainDateISO(); }
      export function built(): number { return new Temporal.PlainDate(7).year; }
      export function counted(): number { return [1, 2].filter(() => typeof Temporal.Now === "object").length; }
    `);
    expect(js2).toEqual(node);
  }, 120_000);
});
