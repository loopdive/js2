// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #5373: what a subclass of Array overrides wins over the built-in method.
import { expect, it } from "vitest";
import { exportsOfTwoFiles } from "./helpers/two-files.js";

const PROVIDER = `
class B extends Array {
  constructor(n, s) { super(n); this.sign = s; }
  toString(radix) { return "B(" + this.length + ":" + radix + ")"; }
  join(sep) { return "J(" + this.length + ")"; }
  valueOf() { return 42; }
}
export function mk() { const b = new B(3, false); b[0] = 1; b[1] = 2; b[2] = 3; return b; }
export function pvDirect() { const b = new B(3, false); return b.toString(); }
export function pvDirectArg() { const b = new B(3, false); return b.toString(10); }
export function pvPlus() { const b = new B(3, false); return "" + b; }
`;

const PROBES = `
function anyStr(x) { return String(x); }
function anyTemplate(x) { return \`\${x}\`; }
function anyMeth(x) { return x.toString(); }
function anyMethArg(x) { return x.toString(10); }
function anyPlus(x) { return "" + x; }
function anyJoin(x) { return x.join(","); }
function anyValueOf(x) { return x.valueOf(); }
function anyReadCall(x) { const f = x.toString; if (!f) { return "ABSENT"; } return String(f.call(x)); }
function anyReadValueOf(x) { const f = x.valueOf; if (!f) { return "ABSENT"; } return String(f.call(x)); }

export function pDirect() { return pvDirect(); }
export function pDirectArg() { return pvDirectArg(); }
export function pPlus() { return pvPlus(); }
export function pString() { return String(mk()); }
export function pTemplate() { return \`\${mk()}\`; }
export function pAnyStr() { return anyStr(mk()); }
export function pAnyTemplate() { return anyTemplate(mk()); }
export function pAnyMeth() { return anyMeth(mk()); }
export function pAnyMethArg() { return anyMethArg(mk()); }
export function pAnyPlus() { return anyPlus(mk()); }
export function pAnyJoin() { return anyJoin(mk()); }
export function pAnyValueOf() { return anyValueOf(mk()); }
export function pAnyReadCall() { return anyReadCall(mk()); }
export function pAnyReadValueOf() { return anyReadValueOf(mk()); }
export function pElement() { return [mk(), 7].join("-"); }
export function pLength() { return mk().length; }
export function pIsArray() { return Array.isArray(mk()) ? 1 : 0; }

export function cDirect() { return [1, 2, 3].toString(); }
export function cAnyMeth() { return anyMeth([1, 2, 3]); }
export function cAnyJoin() { return anyJoin([1, 2, 3]); }
export function cElement() { return [[1, 2], 7].join("-"); }
export function cAnyReadCall() { return anyReadCall([1, 2, 3]); }
`;

const EXPECTED: Record<string, unknown> = {
  pDirect: "B(3:undefined)",
  pDirectArg: "B(3:10)",
  pPlus: "42",
  pLength: 3,
  pIsArray: 1,
  cDirect: "1,2,3",
  cAnyMeth: "1,2,3",
  cAnyJoin: "1,2,3",
  cElement: "1,2-7",
  cAnyReadCall: "1,2,3",
  pString: "B(3:undefined)",
  pTemplate: "B(3:undefined)",
  pAnyStr: "B(3:undefined)",
  pAnyPlus: "42",
  pAnyTemplate: "B(3:undefined)",
  pAnyMeth: "B(3:undefined)",
  pAnyMethArg: "B(3:10)",
  pAnyJoin: "J(3)",
  pAnyValueOf: 42,
  pElement: "B(3:undefined)-7",
  pAnyReadCall: "B(3:undefined)",
  pAnyReadValueOf: "42",
};

it("#5373 answers as Node", async () => {
  const exports = await exportsOfTwoFiles(PROVIDER, "mk, pvDirect, pvDirectArg, pvPlus", PROBES);
  const answers = Object.keys(EXPECTED).map((name) => [name, exports[name]!()]);
  expect(Object.fromEntries(answers)).toEqual(EXPECTED);
});
