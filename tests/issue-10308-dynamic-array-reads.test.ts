// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { irOrdinaryObjectCallableDeclaration } from "../src/ir/runtime/ordinary-object-callables.js";
import type { IrInstr } from "../src/ir/core/nodes.js";
import { type Backend, buildNumberProgram } from "./helpers/number-programs.js";
import { expectedTexts, textProgram } from "./helpers/text-programs.js";

const shared = `
function choose(a, b, c, key) { return [a, b, c][key]; }
function pick(key) { return ["blue", "orange", "gray"][key]; }
function cyclic(n) { return ["blue", "orange", "gray"][n % 3]; }`;

const bodies = {
  "dynamic hits and misses": `
    let s = "";
    for (const k of [0, -0, 1, 2, 3, 0.1, -1, Infinity, NaN, "1", "length", null]) s += pick(k) + ",";
    for(let i=-3;i<10;i++)s+=cyclic(i);
    return s;`,
  "values supplied at run time": `
    let s = "";
    for(let i=0;i<11;i++) s += choose(i, i+1, i+2, i%3) + ",";
    for(let i=0;i<3;i++) s += String(choose(undefined, null, false, i)) + ",";
    return s + (1 / choose(-0, 0, NaN, 0));`,
  "effects and exceptions": `
    let s = "";
    const v = (n) => { s += n; if (n === 7) throw n; return n; };
    const first = [v(1), v(2), v(3)][v(0)]; s += first;
    const a = [v(4), v(5)][v(1)]; s += a;
    try { [v(6), v(7)][v(0)]; } catch(e) { s += "e" + e; }
    try { [v(8), v(9)][v(7)]; } catch(e) { s += "e" + e; }
    return s;`,
  "prototype getter observes the original values and length": `
    let s = "";
    Object.defineProperty(Array.prototype, 5, {configurable:true, get(){s += this.length + ":" + this[1]; return this[0];}});
    try { const a=pick(5); const b=cyclic(2); return s + a + b; } finally { delete Array.prototype[5]; }`,
  "key conversion runs once and holes inherit": `
    let count = 0;
    const k = {toString(){count++;return "1";}};
    const a = pick(k);
    Array.prototype[1] = "inherited";
    try { const i = +k; return a + ["a", , "b"][i] + count; } finally { delete Array.prototype[1]; }`,
  "a getter reuses a receiver across iterations": `
    let last, s = "";
    Object.defineProperty(Array.prototype, 5, {configurable:true, get(){const same = last === this; last = this; return same;}});
    try {
      const row = ["x","y"];
      for(let i=0;i<3;i++) s += row[5];
      return s;
    } finally { delete Array.prototype[5]; }`,
  "identity, aliases and mutations": `
    const a = {}, b = {};
    let s = "";
    for(let i=0;i<2;i++){ s += ([a,b][i]===a); const both=[a,b]; both[i]=b; s += (both[i]===a); }
    return s;`,
};
const names = Object.keys(bodies);
const source = textProgram(shared, Object.values(bodies));
const expected = expectedTexts(source, names.length);

describe.each<Backend>(["wasmgc", "linear"])("#10308 literal array reads (%s)", (backend) => {
  it("allocates only on a miss", () => {
    const program = finalIr("input.js", 'export function run(n) { return ["a", "bb", "ccc"][n % 3]; }', backend);
    const fn = program.ir.functions.find(({ name }) => name === "run")!;
    const creates = (i: IrInstr) =>
      i.kind === "call" && irOrdinaryObjectCallableDeclaration(i.target)?.feature === "js.object.create-array";
    const top = fn.blocks.flatMap((b) => b.instrs);
    expect(top.some(creates)).toBe(false);
    const inMiss = (i: IrInstr): boolean => i.kind === "if" && i.else.some((next) => creates(next) || inMiss(next));
    expect(top.some(inMiss)).toBe(true);
  });
  const answers = buildNumberProgram(source, backend).then(({ value, run }) => [
    value,
    ...names.slice(1).map(() => run()),
  ]);
  it.each(names)("%s", async (name) => {
    const index = names.indexOf(name);
    expect((await answers)[index]).toBe(expected[index]);
  });
});
