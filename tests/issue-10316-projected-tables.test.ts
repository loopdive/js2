// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { finalIr } from "../scripts/annotate-ir.mts";
import { functionContents } from "../src/ir/analysis/function-contents.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { type Backend, buildNumberProgram, expectedNumber } from "./helpers/number-programs.js";

const rows = "const data = [[1,4],[2,5],[3,6],[4,7]];";
const loop = `let s = 0;
  for(let i = 0; i < n; i++) s += Number(data[(offset + i) & 3][0]);
  return s;`;

const reads = `
const matrix = [[-0,1.25], [0,2.25]];
const words = ["abc", "😀"];
const sizes = [["", 3], ["abc"], [1,2], []];
let visits = 0;
function key() { return visits++; }
export function run(){
  let sum = 0;
  for(let i = 0; i < 10; i++) {
    sum += 1/matrix[i&1][0] < 0 ? 13 : 7;
    sum += matrix[i&1][1] + words[i&1].length + sizes[i&3].length;
    sum += words[key()&1][0].length;
  }
  return sum + visits;
}`;

const retained = `
const leaked = [[1],[2]];
const holder = {leaked};
const updated = [[3],[4]];
const holes = [[,1],[9]];
const changed = [[5],[6]];
const keys = ["", "hi"];
const spread = [[...[1,2],3],[4,5]];
const outside = [[8],[7]];
export function run() { return +body(); }
function body() {
  holder.leaked[1][0] = 37;
  updated[1][0]++;
  delete changed[0][0];
  Object.setPrototypeOf(holes[0], Object.create(Array.prototype,{0:{ get(){ return 12; } }}));
  let sum = leaked[1][0] + updated[1][0] + holes[0][0] + spread[0][1];
  if (changed[0][0] === undefined) sum += 100;
  try { sum += keys[0][0].length; } catch { sum += 200; }
  try { sum += outside[2][0]; } catch { sum += 500; }
  return sum;
}`;

describe.each<Backend>(["wasmgc", "linear"])("#10316 projected tables (%s)", (backend) => {
  it("uses a single numeric column on a masked read", () => {
    const source = rows + "export function run(i){return data[i&3][0];}";
    const program = finalIr("rows.js", source, backend);
    const loads = program.ir.functions.flatMap((fn) => functionContents(fn).ofKind("buffer.get"));
    expect(loads.some((read) => read.buffer.contents?.join() === "1,2,3,4")).toBe(true);
  });

  it("preserves number bits, UTF-16 lengths and index effects even for constant columns", async () => {
    expect((await buildNumberProgram(reads, backend)).value).toBe(expectedNumber(reads));
  }, 90000);

  it("keeps aliases, writes, holes, spread, missing indices and their exceptions", async () => {
    expect((await buildNumberProgram(retained, backend)).value).toBe(expectedNumber(retained));
  }, 90000);

  it("takes signed offsets and falls back for other numbers", async () => {
    const result = await compile(rows + `export function run(n: number, offset: number): number { ${loop} }`, {
      ...laneOptions(backend),
      fileName: "columns.ts",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    if (!result.success) throw new Error(result.errors.map(({ message }) => message).join("\n"));
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    (exports.__module_init as (() => void) | undefined)?.();
    const run = exports.run as (n: number, offset: number) => number;
    const expected = new Function("n", "offset", rows + loop);
    for (const n of [0, 3.5, 11, 16390, NaN])
      for (const offset of [0, -0, -3, 5, 0.6, -2.5, 2147483647, -2147483648, 2 ** 53, Infinity, NaN])
        expect(run(n, offset)).toBe(expected(n, offset));
  }, 90000);
});
