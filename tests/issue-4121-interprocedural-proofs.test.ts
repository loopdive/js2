// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { allAnswersWith } from "./helpers/both-answers.js";

const PROGRAMS = [
  `
const o = { g: function(){ return "s"; } };
function g(x){ return x + 1; }
function f(){ var i = g(1); i = i + 1; return o.g().length + i * 2; }
export function main(){ return f(); }
`,
  `
const o = { p: function(){ return "s"; } };
function p(x){ return x > 1; }
function f(){ var b = p(2); return \`\${b}\`.length + o.p().length; }
export function main(){ return f(); }
`,
  `
const o = { m: function(){ return "s"; } };
function m(x){ if (x > 5) { return true; } return x + 1; }
function f(){ var v = m(9); return \`\${v}\`.length + o.m().length; }
export function main(){ return f(); }
`,
  `
const o = { g: function(){ return "s"; } };
function g(x){ return x + 1; }
function f(){ var i = g(1); const h = () => i * 2; return h() + o.g().length; }
export function main(){ return f(); }
`,
  `
const o = { g: function(){ return "s"; } };
function g(x){ return x + 1; }
function f(c){ if (c) { return (typeof v).length; } var v = g(1); return v * 2 + o.g().length; }
export function main(){ return f(1); }
`,
  `
const o = { a: function(){ return "s"; } };
function a(x){ return b(x); }
function b(x){ return a(x); }
function f(){ var i = a(1); i = i + 1; return i * 2 + o.a().length; }
export function main(){ return 0; }
`,
  `
export function f(s){ var i = s.indexOf(";"); i = i + 1; return i * 2; }
`,
];

describe("#4121 slice 2: the route-2 call-definition arm resolves the callee, not its name", () => {
  it.each(PROGRAMS)(
    "program %# answers as in Node",
    async (source) => {
      const { js2, node } = await allAnswersWith(
        { fileName: "program.mjs", allowJs: true, skipSemanticDiagnostics: true },
        source,
        5,
        2,
        3,
      );
      expect(js2).toEqual(node);
    },
    60_000,
  );
});
