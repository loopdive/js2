// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
var alt = new RegExp("^(?:aa|ab|b)+$");
var caps = new RegExp("(a+)(b+)(c*)");
var glob = new RegExp("ab", "g");
var sticky = new RegExp("ab", "y");

function carrierTest(re: any, s: string): boolean { return re.test(s); }

export function run(n: number): number {
  var c = 0;
  for (var i = 0; i < n; i++) {
    if (carrierTest(alt, "aabab")) c += 1;
    if (carrierTest(alt, "aabaz")) c += 2;
    if (carrierTest(caps, "xaaabbc")) c += 4;
    if (carrierTest(caps, "xxx")) c += 8;
    glob.lastIndex = 0;
    if (carrierTest(glob, "zzabzzab")) c += 16;
    c += glob.lastIndex * 100;
    if (carrierTest(glob, "zzabzzab")) c += 32;
    c += glob.lastIndex * 10000;
    glob.lastIndex = 0;
    sticky.lastIndex = 2;
    if (carrierTest(sticky, "zzabzzab")) c += 64;
    c += sticky.lastIndex * 1000000;
    sticky.lastIndex = 0;
    var m = caps.exec("xaaabbc");
    if (m !== null) c += m[1].length * 7 + m[2].length * 13 + m[3].length * 17;
  }
  return c;
}
`,
];

describe("#4185 follow-up: RegExp '.test' scratch and backtrack-frame reuse", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith({ skipSemanticDiagnostics: true }, source, 5, 2, 3);
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
