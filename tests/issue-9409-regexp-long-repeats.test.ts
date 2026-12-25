// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9409 — `{n,m}` with a bound over 1000, as js-yaml writes it (`/^[\s\S]{1025}/u`), in a literal and in a pattern known
// only at run time. The size of the whole program is bounded, so nested repetitions stay refused.
import { describe, expect, it } from "vitest";
import { compilePattern, RepeatTooLargeError } from "../src/regexp-compiler/compile.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

const PATTERNS: readonly (readonly [string, string])[] = [
  ["^[\\s\\S]{1025}", "u"],
  ["^x{2,3000}", ""],
  ["x{1500,}?y", ""],
  ["^(?:x|(y)){1200}$", "i"],
  ["(?<=x{1100})y", ""],
  ["^x{10000}$", ""],
  ["^(?:x?){0,1500}y", ""],
  ["^(?:x|(z?)){2,1200}?y", ""],
];
/** Lengths at, below and above each bound. */
const LENGTHS = [1, 1024, 1025, 1100, 1200, 1500, 3001, 10000, 10001];

const program = (regExps: readonly string[]): string => `var out = "";
function show(r) {
  ${JSON.stringify(LENGTHS)}.forEach(function (n) {
    ["", "y"].forEach(function (end) {
      var m = r.exec("x".repeat(n) + end);
      out += (m ? m.index + ":" + m[0].length + ":" + m[1] : "-") + ";";
    });
  });
}
${regExps.map((r) => `show(${r});`).join("\n")}`;

describe("#9409 — repetitions over 1000 agree with node", () => {
  it("in literals", () => agrees(program(PATTERNS.map(([source, flags]) => `/${source}/${flags}`))), SLOW);

  it(
    "in patterns known only at run time",
    () =>
      agrees(
        `var none = Math.random() > 2 ? "z" : "";
${program(PATTERNS.map(([source, flags]) => `new RegExp(${JSON.stringify(source)} + none, "${flags}")`))}`,
      ),
    SLOW,
  );

  it("refuses a program that nested repetitions make too long", () => {
    expect(() => compilePattern("(?:(?:a{1000}){1000}){1000}", 0)).toThrow(RepeatTooLargeError);
  });

  it("runs a program beside a literal it cannot build", () =>
    agrees(`function f(t) { return /^(?:[ab]{0,50}){10000}$/.test(t); }
var out = "alive";`));
});
