// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
function A(){} A.prototype.next = function(){ return "7"; };
function B(){} B.prototype.next = function(){ return 3; };
function f(s){
  let acc = 0;
  let i = 0;
  while (i < 10) { acc = s.next(); acc = acc * 3; i = i + 1; }
  return acc - 1;
}
export function main(){ return f(new A()) * 1000 + f(new B()); }
`,
  `
function mk(){ return { foo: function(){ return "12"; } }; }
function f(s){ let acc = 0; acc = s.foo(); return acc * 3 - 1; }
export function main(){ return f(mk()); }
`,
  `
function mk(){ return { foo: function(){ return "zz"; } }; }
function f(s){ let acc = 0; acc = s.foo(); return acc * 3 - 1; }
export function main(){ return f(mk()); }
`,
  `
function mk(){ return { foo: function(){ return null; } }; }
function f(s){ let acc = 0; acc = s.foo(); return acc * 3 - 1; }
export function main(){ return f(mk()); }
`,
  `
function mk(){ return { foo: function(){ return undefined; } }; }
function f(s){ let acc = 0; acc = s.foo(); return acc * 3 - 1; }
export function main(){ return f(mk()); }
`,
  `
function f(o){ let b = 0; b = o.flag(); return \`\${b}\`; }
export function main(){ return 0; }
`,
  `
function f(s){ let i = 0; i = s.foo(); const g = () => i * 2; return g(); }
export function main(){ return 0; }
`,
  `
function f(s, c){ if (c) { return typeof v; } var v = 0; v = s.foo(); return v * 2; }
export function main(){ return 0; }
`,
  `
function f(s){ let i = 0n; i = s.foo(); return i * 2n; }
export function main(){ return 0; }
`,
  `
function f(s){ let x = 0; x = s.foo(); return x.length; }
export function main(){ return 0; }
`,
  `
function f(){ let n = 1; n = "s"; return typeof n; }
export function main(){ return 0; }
`,
  `
function f(s){ var a = 0; var b = 0; a = b; b = a; a = s.foo(); return a * 2; }
export function main(){ return 0; }
`,
];

describe("#4121: admission keys on the emitted representation, not the declared type", () => {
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
