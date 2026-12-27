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

/** The vector in the struct of an array. */
const MEMORY = "fieldName=elements";
/** What reads an array of any kind, and what makes a key of any value. */
const OF_ANY_KIND = /@js\.object\.(typed-array|get-index|set-index)|@__member_[gs]et/;

const STEP = "for (let i = 1; i < u.length; i++) u[i] = v[i] + u[i - 1] * 0.5;";
const READ = "let h = 0; for (let i = 0; i < 9; i++) h = h * 3 + at(i);";
const FILL = "for (let i = 0; i < n; i++) v[i] = i * 1.5 - 3;";

/** The ways to keep arrays without a class. */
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
};

const MADE_LATER = `
    let u, v; function make(n) { u = new Float64Array(n); v = new Int32Array(n); ${FILL} }
    function step() { ${STEP} } function at(i) { return u[i]; }
    export function test() { make(9); step(); ${READ} return h; }`;

/** Reads that find no array yet, or none any more, and functions that stop in between. */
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
      t(() => s); t(() => w === v); drop(); t(() => u[0]); t(() => u);
      return out.join();
    }`,
  "read by a generator and passed on": `
    function sum(d) { let s = 0; for (let i = 0; i < d.length; i++) s = s * 3 + d[i]; return s; }
    function test() {
      const u = new Float64Array(4); function* each() { for (let i = 0; i < u.length; i++) { u[i] += 1; yield u[i]; } }
      u[2] = 0.5; for (const x of each()) { t(() => x); u[3] = x; } t(() => sum(u));
      const later = () => sum(u) + u.at(-1); t(later);
      return out.join();
    }`,
  "with a fixed length in a module, read by inner functions": `
    const u = new Float64Array(8), v = new Float64Array(Math.sqrt(16));
    function test() {
      const at = (d, i) => d[i], put = (i, x) => { u[i] = x; v[i] = x * 2; };
      put(1, 1.5); put(7, 9); t(() => at(u, 7)); t(() => at(v, 7)); t(() => at(v, 1)); t(() => u.length * 10 + v.length);
      return out.join();
    }`,
};

async function agrees(program: string): Promise<void> {
  const expected = engineAnswerOf(program);
  for (const target of ["standalone", "linear"])
    expect({ target, answer: (await run(program, "real", { target })).answer }).toEqual({ target, answer: expected });
}

describe("#10098 typed arrays that functions inside read", { timeout: 120_000 }, () => {
  it.each(Object.entries(KEPT))("are memory %s", async (_, source) => {
    const ir = annotateIr("main.js", source);
    expect(ir).toContain(MEMORY);
    expect(ir).not.toMatch(OF_ANY_KIND);
    await agrees(source.replace("export ", ""));
  });

  it("are memory for functions of a module that make them later", async () => {
    // What reads an array of any kind throws the error where there is none yet.
    expect(annotateIr("main.js", MADE_LATER)).toContain(MEMORY);
    await agrees(MADE_LATER.replace("export ", ""));
  });

  it.each(Object.entries(OTHERS))("answer as in the JS engine, %s", (_, source) => agrees(REPORT + source));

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
