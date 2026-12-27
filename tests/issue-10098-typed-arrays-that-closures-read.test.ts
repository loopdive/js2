// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #10098: a typed array that a function inside reads is memory of numbers, also in a program without a class. Each
 * program runs on both backends and in the JS engine.
 */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { engineAnswerOf, REPORT, run } from "./helpers/sealed-programs.js";

/** What makes an array of any kind, and what reads one. */
const OF_ANY_KIND = /@js\.object\.(create-typed-array|typed-array|get-index|set-index)|@__member_[gs]et/;
const MAKES_ANY_KIND = "@js.object.create-typed-array";

const STEP = "for (let i = 1; i < u.length; i++) u[i] = v[i] + u[i - 1] * 0.5;";
const READ = "let h = 0; for (let i = 0; i < 9; i++) h = h * 3 + at(i);";
const FILL = "for (let i = 0; i < n; i++) v[i] = i * 1.5 - 3;";

/** The ways to keep arrays without a class. No access goes through what reads an array of any kind. */
const KEPT: Readonly<Record<string, string>> = {
  "for a declared function": `
    export function test() {
      const n = 9, u = new Float64Array(n), v = new Float64Array(n);
      function step() { ${STEP} } function at(i) { return u[i]; }
      ${FILL} step(); step(); ${READ} return h;
    }`,
  "for functions that a constructor stores in its object": `
    function Field(n) {
      const u = new Float32Array(n), v = new Int16Array(n);
      this.step = function () { ${STEP} }; this.at = (i) => u[i]; ${FILL}
    }
    export function test() { const f = new Field(9); f.step(); f.step(); const at = f.at; ${READ} return h; }`,
  "for the methods of a literal": `
    function field(n) {
      const u = new Float64Array(n), v = new Uint8Array(n); ${FILL}
      return { step() { ${STEP} }, get(i) { return u[i]; } };
    }
    export function test() { const f = field(9); f.step(); const at = (i) => f.get(i); ${READ} return h; }`,
  "for functions of a module, of a length known at run time": `
    const n = Math.sqrt(81), u = new Float64Array(n), v = new Float64Array(n);
    function step() { ${STEP} } function at(i) { return u[i]; }
    export function test() { ${FILL} step(); ${READ} return h; }`,
  "for the code of a module, of a length known at run time": `
    const n = Math.sqrt(81), u = new Float64Array(n), v = new Float64Array(n);
    function step(u, v) { ${STEP} } ${FILL} step(u, v); step(u, v);
    export function test() { const at = (i) => u[i]; ${READ} return h; }`,
};

/** Reads that find no array yet, or none any more, functions that stop in between, and what else the program has. */
const OTHERS: Readonly<Record<string, string>> = {
  "read before they are there": `
    function test() {
      const at = (i) => u[i], size = () => v.length;
      t(() => at(0)); t(() => size()); t(() => { u[0] = 1; });
      const u = new Float64Array(3); var v = new Uint8Array([4, 5, 260]);
      u[1] = 2.5; t(() => at(1)); t(() => at(3)); t(() => size()); t(() => v[2]);
      return out.join();
    }`,
  "read before their case of a switch ran": `
    function pick(k) { switch (k) { case 0: const u = new Float64Array(2); case 1: { const at = () => u[1]; return at(); } } }
    function test() { t(() => pick(0)); t(() => pick(1)); return out.join(); }`,
  "one for each pass and call": `
    function test() {
      const fs = [];
      for (let k = 1; k < 4; k++) { const u = new Int8Array(k); u[k - 1] = k * 50; fs.push((i) => u[i]); }
      for (const f of fs) for (let i = 0; i < 4; i++) t(() => f(i));
      return out.join();
    }`,
  "replaced by a function inside": `
    function test() {
      let u = new Float64Array(4), v = new Float64Array(6); const w = u;
      const swap = () => { const s = u; u = v; v = s; }, drop = () => { u = null; };
      u[1] = 7; let s = 0;
      for (let i = 0; i < u.length; i++) { if (i === 1) swap(); s = s * 10 + u.length + v[1]; }
      t(() => s); t(() => w === v); drop(); t(() => u[0]); t(() => u === null);
      return out.join();
    }`,
  "read by a generator and passed on": `
    function sum(d) { let s = 0; for (let i = 0; i < d.length; i++) s = s * 3 + d[i]; return s; }
    function test() {
      const u = new Float64Array(4); function* each() { for (let i = 0; i < u.length; i++) { u[i] += 1; yield u[i]; } }
      u[2] = 0.5; for (const x of each()) { t(() => x); u[3] = x; } t(() => sum(u));
      const later = () => sum(u) + u[u.length - 1]; t(later);
      return out.join();
    }`,
  "made by a generator that hands them on": `
    function sum(d) { let s = 0; for (let i = 0; i < d.length; i++) s = s * 3 + d[i]; return s; }
    function* steps(n) { const u = new Float64Array(n), v = new Float64Array(n); ${FILL} ${STEP} yield sum(u); yield sum(v); }
    function test() { t(() => sum(new Float64Array(3))); for (const s of steps(9)) t(() => s); return out.join(); }`,
  "with a fixed length in a module, read by inner functions": `
    const u = new Float64Array(8), v = new Float64Array(Math.sqrt(16));
    function test() {
      const at = (d, i) => d[i], put = (i, x) => { u[i] = x; v[i] = x * 2; };
      put(1, 1.5); put(7, 9); t(() => at(u, 7)); t(() => at(v, 7)); t(() => at(v, 1)); t(() => u.length * 10 + v.length);
      return out.join();
    }`,
  "made later by a function of their module": `
    let u, v; function make(n) { u = new Float64Array(n); v = new Int32Array(n); ${FILL} }
    function step() { ${STEP} } function at(i) { return u[i]; }
    function test() { make(9); step(); ${READ} return h; }`,
  "beside an object of any form": `
    const settings = { width: 4, factor: 0.5 };
    function test() {
      const u = new Float64Array(8); const step = () => { for (let i = 1; i < u.length; i++) u[i] = u[i - 1] * settings.factor + i; };
      step(); step(); t(() => JSON.stringify(settings)); t(() => u[settings.width]); t(() => u[7]);
      return out.join();
    }`,
  "beside plain arrays of functions and rows": `
    function test() {
      const u = new Int32Array(4), rows = [], names = ["a", "b"];
      for (let k = 0; k < 3; k++) { const row = []; for (let i = 0; i < 4; i++) row.push(i * k + 0.5); rows.push(row); }
      const add = (k) => { for (let i = 0; i < 4; i++) u[i] += rows[k][i] * 2; }, drop = () => rows.pop();
      add(1); add(2); drop(); t(() => add(2)); t(() => rows.length + names[2] + names[1]);
      rows[0][6] = 1; t(() => rows[0][5]); t(() => rows[0].length); t(() => u[0] * 1000 + u[3]);
      return out.join();
    }`,
};

/** Uses of arrays whose value no expression has, so that no array of the program is a struct. */
const UNSEEN_USES: Readonly<Record<string, string>> = {
  "the pattern of a loop": "for ([ z = 4, y ] of list) s = s * 3 + z * y;",
  "the object pattern of a loop": "for ({ 0: z, length: y } of list) s = s * 3 + z * y;",
  "a pattern in a pattern": "({ first: [ z ], last: { 1: y } } = { first: list[0], last: list[2] }); s = z * 10 + y;",
  "a built-in function with a bound receiver": "const isList = Array.isArray.bind(null); s = isList(list[0]) ? 1 : 2;",
};

/** Nothing is known of code that no export runs. */
const exported = (source: string): string => REPORT + source.replace(/^ *function test/m, "export function test");

async function agrees(source: string): Promise<void> {
  const program = REPORT + source;
  const expected = engineAnswerOf(program);
  for (const target of ["standalone", "linear"])
    expect({ target, answer: (await run(program, "real", { target })).answer }).toEqual({ target, answer: expected });
}

describe("#10098 typed arrays that functions inside read", { timeout: 120_000 }, () => {
  it.each(Object.entries(KEPT))("are memory %s", async (_, source) => {
    expect(annotateIr("main.js", source)).not.toMatch(OF_ANY_KIND);
    await agrees(source.replace("export ", ""));
  });

  it.each(Object.entries(OTHERS))("are memory and answer as in the JS engine, %s", async (_, source) => {
    expect(annotateIr("main.js", exported(source))).not.toContain(MAKES_ANY_KIND);
    await agrees(source);
  });

  it.each(Object.entries(UNSEEN_USES))("answer as in the JS engine beside arrays for %s", async (_, use) => {
    await agrees(`
      function read(n) { const list = [[5, 1], [n, 2]]; list.push([7, 3]); let z, y, s = 0; ${use} return s; }
      function test() {
        const u = new Float64Array(4), put = (i, x) => { u[i] = x; };
        for (let i = 0; i < 4; i++) put(i, read(i)); t(() => u.join());
        return out.join();
      }`);
  });

  it.each(["wasmgc", "linear"] as const)("answer as in the JS engine from another module on %s", async (backend) => {
    const files = {
      "field.js": `import { n } from "./size.js"; export const u = new Float64Array(n); let v = new Float64Array(n);
        export { v }; export function step() { for (let i = 1; i < n; i++) u[i] = u[i - 1] * 2 + v[i]; v = new Float64Array(3); }`,
      "size.js": "export const n = Math.sqrt(36);",
      "main.js": `import { step, u, v } from "./field.js"; const at = (i) => u[i] + v.length;
        export function test() { v[2] = 5; step(); return at(5) * 10 + v[2]; }`,
    };
    const result = await compileMulti(files, "main.js", {
      ...laneOptions(backend),
      allowJs: true,
      skipSemanticDiagnostics: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.success, result.errors.map(({ message }) => message).join()).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports.test as () => number)()).toBe(430);
  });
});
