// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { nativeRegExpSearches } from "./helpers/native-regexp-search.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

// Compile from parameters so that the run-time compiler sorts the ranges.
const dynamic = String.raw`
var out = "";
function check(pattern, flags, text, start) {
  var re = new RegExp(pattern, flags);
  re.lastIndex = start;
  var match = re.exec(text);
  out += (match ? match.index + ":" + match[0] + ":" + match[1] : "-") + "/" + re.lastIndex + ";";
}
check("[zà-öa-ca-f]+", "gy", "!afzàö", 1);
check("[zà-öa-ca-f]+", "y", "!g", 1);
check("[0-9A-C]([zà-öa-ca-f]+)", "y", "!Bafzàö", 1);
check("[0-9A-C]([zà-öa-ca-f]+)", "y", "!BB", 1);
check("[^zà-öa-ca-f]+", "g", "!agyz", 1);
check("[^zà-öa-ca-f]", "y", "ab", 2);
check("([k-s0-9]+)s", "giu", "--Kſ4ſ", 0);
check("[a-z0-9]+", "giv", "--Kſ4", 0);
check("(?<=([x-za-c]+))!", "g", "...axy!", 0);
check("^(?:[x-za-c]|axD)+?([x-za-c])!$", "y", "axDc!", 0);
check("[^]", "y", "?", 0);
check("[]", "g", "?", 0);

// Exercise every bit, including both ends of each 32-unit word. A later
// class must not see the earlier class's index or mistake a range for one.
function membership(pattern) {
  var re = new RegExp(pattern, "y");
  for (var i = 0; i <= 130; ++i) {
    re.lastIndex = 0;
    out += re.test(String.fromCharCode(i)) ? "+" : "-";
  }
}
membership("[\\x00\\x1e-\\x22\\x3f-\\x60\\x7f-\\xff]");
membership("[^\\x01-\\x1f\\x21-\\x3e\\x40-\\x5f\\x61-\\x7f]");
membership("[\\x00-\\x7f\\u1234]");
membership("[\\u0100\\uffff]");
check("[a-z0-9][!][^0-9A-Za-z]+", "y", "A1!_?雪", 1);
check("(?<=[a-f0-9])(?=[~a-z])([~a-z]+)", "y", "3~x", 1);
// Distinct middle ranges collide even with the same first and last endpoints.
check("[a-fk-ot-z][^a-fk-ot-z][a-fp-rt-z]", "gy", "arr", 0);
check("[a-fk-ot-z][a-fp-rt-z]", "y", "al", 0);
// Identical ASCII bits and bucket, different Unicode members.
check("[a\u0100\u0300][a\u0200\u0300]", "uy", "a\u0200", 0);
check("[a\u0100\u0300][a\u0200\u0300]", "uy", "a\u0100", 0);
check("\\b[0-9a-z]+\\b", "iuy", "!Ka3!", 1);
// The same VM also runs literals, whose original table has no index.
var pair = /(?=.)[0-9A-C][zà-öa-f]/y;
pair.lastIndex = 0;
out += pair.test("Ba");
pair.lastIndex = 0;
out += pair.test("BB");
`;

describe("#10315 sorted RegExp class intervals", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(backend, async () => {
      await agreesWithNode(dynamic, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    });
  }

  it("matches the ends and gaps of literal ranges inside a sticky slice", () => {
    const programs = nativeRegExpSearches([
      { pattern: "[zyx0-39b-fd-ha]", flags: "" },
      { pattern: "[^zyx0-39b-fd-ha]", flags: "" },
      { pattern: "[雪à-öax0-3m9h]", flags: "" },
      { pattern: "[😀-😃a-cà-ö]", flags: "u" },
      { pattern: "[^😀-😃a-cà-ö]", flags: "u" },
      { pattern: "[à-ö]", flags: "u" },
      { pattern: "[^]", flags: "u" },
      { pattern: "[]", flags: "u" },
    ]);
    for (const program of programs) {
      const re = new RegExp(program.pattern, program.flags + "y");
      for (const ch of "\0/03489:\u0060ahimwxz{ßàö÷雪\ud800🗿😀😃😄\uffff") {
        const text = "a!" + ch + "0";
        const result = program.search("interpreter", { text, offset: 1, behind: 1, start: 1, sticky: true });
        re.lastIndex = 1;
        const match = re.exec(text.slice(1, -1));
        expect(result, re + " " + ch).toEqual(match ? [match.index, re.lastIndex] : "no match");
      }
    }
  });

  it("uses the second literal class's table when taking the first interval", () => {
    const [pair] = nativeRegExpSearches([{ pattern: "[0-9A-C][zà-öa-f]", flags: "" }]);
    expect(pair!.search("interpreter", { text: "Ba", sticky: true })).toEqual([0, 2]);
    expect(pair!.search("interpreter", { text: "BB", sticky: true })).toBe("no match");
  });

  it("charges a repeated class the same steps on either side of the second lower bound", () => {
    // At 12,822 units this lazy run uses exactly the step budget. One more anchor must trap.
    const pattern = String.raw`^(?=.)(?:[x-za-cm]|(?:\B){122}q)+?b`;
    const programs = nativeRegExpSearches([pattern, "^" + pattern].map((pattern) => ({ pattern, flags: "" })));
    for (const unit of ["a", "x"]) {
      const text = unit.repeat(12822);
      expect(programs.map((program) => program.search("interpreter", { text, sticky: true }))).toEqual([
        "no match",
        "unreachable",
      ]);
    }
  });
});
