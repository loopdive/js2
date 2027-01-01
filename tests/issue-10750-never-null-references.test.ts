// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10750: a reference that is never null is cast to its class once, and no later read asks for null again. */
import { describe, expect, it } from "vitest";
import { answerAndTextOf, engineAnswerOf, run } from "./helpers/sealed-programs.js";

const READER = `
function Kind(label) { this.label = label; }
function Reader(kind) { this.kind = kind; this.kinds = []; }
Reader.prototype.take = function (kind) { this.kind = kind; this.kinds.push(kind); if (this.kinds.length === 5) this.take(kinds.b); return this.kind.label; };
var kinds = { a: new Kind("a"), b: new Kind("b") };`;

/** The types of the casts that let null through, apart from those of a value that is already known to be no null. */
const nullableCasts = (text: string): string[] =>
  [...text.matchAll(/(.*)\n(?:\s+local\.tee \d+\n)?\s+ref\.cast null \(ref null (\d+)\)/g)]
    .filter(([, before, type]) => !before!.endsWith(`ref.cast (ref ${type})`))
    .map(([, , type]) => type!);

describe("#10750 references that are never null", { timeout: 60_000 }, () => {
  it("are cast to the class itself", async () => {
    const source = `${READER}
function test() { var r = new Reader(kinds.a), s = ""; for (var i = 0; i < 7; i++) s += r.take(i > 1 ? kinds.b : kinds.a); return s; }`;
    const { answer, text } = await answerAndTextOf(source, "test");
    expect(answer).toBe(engineAnswerOf(source));
    expect(text).toContain("ref.cast");
    expect(nullableCasts(text)).toEqual([]);
  });

  it.each(["null", "undefined"])("leave a place for %s where the program stores it", async (absent) => {
    const source = `${READER}
function test() { var r = new Reader(kinds.a), s = r.take(kinds.b); r.kind = ${absent}; try { s += r.kind.label; } catch (e) { s += e instanceof TypeError; } return s + r.kind; }`;
    for (const target of ["standalone", "linear"])
      expect((await run(source, "real", { target })).answer).toBe(engineAnswerOf(source));
  });
});
