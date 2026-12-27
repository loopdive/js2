// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
function P(v){ this.v = v; }
P.prototype.inc = function(){ this.v = this.v + 1; return this.v; };
function benchMethod(){
  var p = new P(0);
  var s = 0;
  for (var i = 0; i < 1000; i++) { s = s + p.inc(); }
  return s;
}
export function main(){ return benchMethod(); }
`,
  `
function f(){ let b = true; b = "s"; return typeof b; }
export function main(){ return f(); }
`,
  `
function f(){ let n = 1; n = "s"; return typeof n; }
export function main(){ return f(); }
`,
  `
function f(){ let n = 1; n = true; return typeof n; }
export function main(){ return f(); }
`,
  `
function Q(){}
Q.prototype.q = function(c){ return c ? "s" : 1; };
function f(o){ let n = 1; n = o.q(1); return n; }
export function main(){ return f(new Q()); }
`,
  `
function f(){ var s = s + 1; return s; }
export function main(){ return f(); }
`,
  `
function f(){ var a = b; var b = a; return a; }
export function main(){ return f(); }
`,
];

describe("#4122: an unresolvable assignment does not demote a proven-numeric slot", () => {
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
