// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
function Bag(seed) { this.seed = seed; }
export function main() {
  var total = 0;
  for (var seed = 0; seed < 41; seed++) {
    var bag = new Bag(seed);
    if (seed > 0) bag.p00 = 0;
    if (seed > 1) bag.p01 = 1;
    if (seed > 2) bag.p02 = 2;
    if (seed > 3) bag.p03 = 3;
    if (seed > 4) bag.p04 = 4;
    if (seed > 5) bag.p05 = 5;
    if (seed > 6) bag.p06 = 6;
    if (seed > 7) bag.p07 = 7;
    if (seed > 8) bag.p08 = 8;
    if (seed > 9) bag.p09 = 9;
    if (seed > 10) bag.p10 = 10;
    if (seed > 11) bag.p11 = 11;
    if (seed > 12) bag.p12 = 12;
    if (seed > 13) bag.p13 = 13;
    if (seed > 14) bag.p14 = 14;
    if (seed > 15) bag.p15 = 15;
    if (seed > 16) bag.p16 = 16;
    if (seed > 17) bag.p17 = 17;
    if (seed > 18) bag.p18 = 18;
    if (seed > 19) bag.p19 = 19;
    if (seed > 20) bag.p20 = 20;
    if (seed > 21) bag.p21 = 21;
    if (seed > 22) bag.p22 = 22;
    if (seed > 23) bag.p23 = 23;
    if (seed > 24) bag.p24 = 24;
    if (seed > 25) bag.p25 = 25;
    if (seed > 26) bag.p26 = 26;
    if (seed > 27) bag.p27 = 27;
    if (seed > 28) bag.p28 = 28;
    if (seed > 29) bag.p29 = 29;
    if (seed > 30) bag.p30 = 30;
    if (seed > 31) bag.p31 = 31;
    if (seed > 32) bag.p32 = 32;
    if (seed > 33) bag.p33 = 33;
    if (seed > 34) bag.p34 = 34;
    if (seed > 35) bag.p35 = 35;
    if (seed > 36) bag.p36 = 36;
    if (seed > 37) bag.p37 = 37;
    if (seed > 38) bag.p38 = 38;
    if (seed > 39) bag.p39 = 39;
    var present = 0;
    if ("p00" in bag) present = present + 1;
    if ("p01" in bag) present = present + 1;
    if ("p02" in bag) present = present + 1;
    if ("p03" in bag) present = present + 1;
    if ("p04" in bag) present = present + 1;
    if ("p05" in bag) present = present + 1;
    if ("p06" in bag) present = present + 1;
    if ("p07" in bag) present = present + 1;
    if ("p08" in bag) present = present + 1;
    if ("p09" in bag) present = present + 1;
    if ("p10" in bag) present = present + 1;
    if ("p11" in bag) present = present + 1;
    if ("p12" in bag) present = present + 1;
    if ("p13" in bag) present = present + 1;
    if ("p14" in bag) present = present + 1;
    if ("p15" in bag) present = present + 1;
    if ("p16" in bag) present = present + 1;
    if ("p17" in bag) present = present + 1;
    if ("p18" in bag) present = present + 1;
    if ("p19" in bag) present = present + 1;
    if ("p20" in bag) present = present + 1;
    if ("p21" in bag) present = present + 1;
    if ("p22" in bag) present = present + 1;
    if ("p23" in bag) present = present + 1;
    if ("p24" in bag) present = present + 1;
    if ("p25" in bag) present = present + 1;
    if ("p26" in bag) present = present + 1;
    if ("p27" in bag) present = present + 1;
    if ("p28" in bag) present = present + 1;
    if ("p29" in bag) present = present + 1;
    if ("p30" in bag) present = present + 1;
    if ("p31" in bag) present = present + 1;
    if ("p32" in bag) present = present + 1;
    if ("p33" in bag) present = present + 1;
    if ("p34" in bag) present = present + 1;
    if ("p35" in bag) present = present + 1;
    if ("p36" in bag) present = present + 1;
    if ("p37" in bag) present = present + 1;
    if ("p38" in bag) present = present + 1;
    if ("p39" in bag) present = present + 1;
    // Every earlier property must still read back its own value, so a shared
    // word cannot be silently clobbering a sibling's storage either.
    var sum = 0;
    if (bag.p00 !== undefined) sum = sum + bag.p00;
    if (bag.p01 !== undefined) sum = sum + bag.p01;
    if (bag.p02 !== undefined) sum = sum + bag.p02;
    if (bag.p03 !== undefined) sum = sum + bag.p03;
    if (bag.p04 !== undefined) sum = sum + bag.p04;
    if (bag.p05 !== undefined) sum = sum + bag.p05;
    if (bag.p06 !== undefined) sum = sum + bag.p06;
    if (bag.p07 !== undefined) sum = sum + bag.p07;
    if (bag.p08 !== undefined) sum = sum + bag.p08;
    if (bag.p09 !== undefined) sum = sum + bag.p09;
    if (bag.p10 !== undefined) sum = sum + bag.p10;
    if (bag.p11 !== undefined) sum = sum + bag.p11;
    if (bag.p12 !== undefined) sum = sum + bag.p12;
    if (bag.p13 !== undefined) sum = sum + bag.p13;
    if (bag.p14 !== undefined) sum = sum + bag.p14;
    if (bag.p15 !== undefined) sum = sum + bag.p15;
    if (bag.p16 !== undefined) sum = sum + bag.p16;
    if (bag.p17 !== undefined) sum = sum + bag.p17;
    if (bag.p18 !== undefined) sum = sum + bag.p18;
    if (bag.p19 !== undefined) sum = sum + bag.p19;
    if (bag.p20 !== undefined) sum = sum + bag.p20;
    if (bag.p21 !== undefined) sum = sum + bag.p21;
    if (bag.p22 !== undefined) sum = sum + bag.p22;
    if (bag.p23 !== undefined) sum = sum + bag.p23;
    if (bag.p24 !== undefined) sum = sum + bag.p24;
    if (bag.p25 !== undefined) sum = sum + bag.p25;
    if (bag.p26 !== undefined) sum = sum + bag.p26;
    if (bag.p27 !== undefined) sum = sum + bag.p27;
    if (bag.p28 !== undefined) sum = sum + bag.p28;
    if (bag.p29 !== undefined) sum = sum + bag.p29;
    if (bag.p30 !== undefined) sum = sum + bag.p30;
    if (bag.p31 !== undefined) sum = sum + bag.p31;
    if (bag.p32 !== undefined) sum = sum + bag.p32;
    if (bag.p33 !== undefined) sum = sum + bag.p33;
    if (bag.p34 !== undefined) sum = sum + bag.p34;
    if (bag.p35 !== undefined) sum = sum + bag.p35;
    if (bag.p36 !== undefined) sum = sum + bag.p36;
    if (bag.p37 !== undefined) sum = sum + bag.p37;
    if (bag.p38 !== undefined) sum = sum + bag.p38;
    if (bag.p39 !== undefined) sum = sum + bag.p39;
    total = total + present * 1000 + sum;
  }
  return total;
}
`,
  `
export function main() {
  var o = { a: true, b: false, c: true };
  var score = 0;
  if (o.a === true) score = score + 1;
  if (o.b === false) score = score + 2;
  if (o.a === o.c) score = score + 4;         // two boxes, same value
  if (o.a === o.b) score = score + 8;         // must stay false
  if (!o.b) score = score + 16;
  if (o.a) score = score + 32;
  if (typeof o.a === "boolean") score = score + 64;
  if (o.a == 1) score = score + 128;          // loose: boolean -> number
  if (o.b == 0) score = score + 256;
  score = score + (o.a + 1) * 512;            // ToNumber(true) === 1
  var flipped = !o.a;
  if (flipped === false) score = score + 4096;
  return score;
}
`,
];

describe("#3780: packed own-presence flags", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith(
        { fileName: "program.mjs", allowJs: true, skipSemanticDiagnostics: true },
        source,
      );
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
