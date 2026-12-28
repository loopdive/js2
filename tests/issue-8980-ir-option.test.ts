// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8980) The IR path as an option of the package. Strings, arrays and objects: `issue-8932-value-bridge.test.ts`. */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { compile, compileMulti, type CompileOptions, type CompileResult } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

type Api = Record<string, (...args: any[]) => any>;

async function load(result: CompileResult): Promise<Api> {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return wrapCompiledExports(result, instance) as Api;
}

/** Programs that the default path answers wrong (#8937). */
const PROGRAMS: Record<string, string> = {
  "read 0.5/NaN index": 'const a = [1, 2]; let s = ""; for (const i of [0.5, NaN]) s += a[i] + ","; return s;',
  "join null in mixed": 'const a = [1, "a", null, true]; return a.join("-");',
  "number array gets string": 'const a = [1, 2]; a[1] = "x"; return a.join() + typeof a[1];',
  "forEach over hole": 'const a = [1, , 3]; let c = 0; a.forEach(() => c++); return "" + c;',
  "delete element": 'const a = [1, 2, 3]; delete a[1]; return a.length + "," + (1 in a) + "," + a.join();',
  "Array.from arraylike string": 'return Array.from({ length: 2, 0: "a" }).join();',
  "find no match": 'const a = [5, 12, 8]; return "" + a.find((x) => x > 99);',
  "prev cur links":
    'let prev = { v: 0 }; for (let i = 1; i < 4; i++) { const cur = { v: prev.v + i, p: null }; if (i % 2) cur.p = prev; prev = cur; } return prev.v + "," + (prev.p ? prev.p.v : "n");',
  "reverse list":
    'class N { constructor(v, n) { this.v = v; this.n = n; } }  let h = null; for (let i = 0; i < 5; i++) h = new N(i, h); let r = null; while (h) { const n = h.n; h.n = r; r = h; h = n; } let s = ""; for (let p = r; p; p = p.n) s += p.v; return s;',
  "map of objects count":
    'const m = new Map(); for (let i = 0; i < 20; i++) { const k = "k" + (i % 3); m.set(k, { n: (m.get(k)?.n ?? 0) + i }); } let s = ""; for (const v of m.values()) s += v.n + ","; return m.size + "," + s;',
  "var in if": 'function f(x) { if (x) { var q = 3; } return q; }  return f(0) + "," + f(1);',
  "optional call missing": 'const o = { a: { v: 3 } }; return "" + o.a.zz?.() + o.b?.f();',
  "json undefined": "return JSON.stringify({ a: 1, b: undefined });",
  "json undefined nested": "return JSON.stringify({ a: [1, { b: undefined, c: null }] });",
  "oob arith byte table":
    'const B = new Uint8Array(4);  let h = 1; for (let i = 0; i < 6; i++) h = h + (B[i] ?? 7); let k = 1; for (let i = 0; i < 6; i++) k = k + B[i]; return h + "," + k;',
  "typed inc": "const a = new Int32Array(2); a[0] = 2147483647; a[0]++; return a.join();",
  "typed postinc u8": 'const a = new Uint8Array([255]); a[0]++; return "" + a[0];',
  "uint32 read xor store":
    "const w = new Uint32Array(2); w[0] = 0x9e3779b9 ^ 0; w[1] = (1 * 0x9e3779b9) ^ (1 << 30); return w.join();",
  "undefined field of number object":
    'let o = { v: 1 }; const keep = o; o = { ...o, w: 2 }; return keep.v + "," + keep.w + "," + o.w;',
  "dynamic key inc": 'const o = { a: 1 }; const k = "a"; o[k]++; return o.a + JSON.stringify(o);',
  "method this lost": 'const o = { f() { return this === o; } }; return "" + (0, o.f)();',
  "nullish assign new prop": 'const o = { v: 1 }; o.w ??= 4; return "" + o.w;',
  "destruct entries": 'let s = ""; const m = new Map([[1, 2], [3, 4]]); for (const [a, b] of m) s += a + b; return s;',
  "overflow decrement": 'let i = -2147483647; let s = ""; for (let k = 0; k < 4; k++) { s += i + ","; i--; } return s;',
  "counter past 2^31": 'let s = ""; for (let i = 2147483640; i <= 2147483647; i += 3) s += i + ","; return s;',
  "uint32 sum": 'const u = new Uint32Array([4000000000, 4000000000]); return u[0] + u[1] + "," + u[0] * 2;',
};

describe("#8980 compile(source, { ir: true })", () => {
  it.each(["standalone", "linear"] as const)(
    "gives JavaScript's answers: %s",
    async (target) => {
      const names = Object.keys(PROGRAMS);
      const source = names.map((name, index) => `export function p${index}() { ${PROGRAMS[name]} }`).join("\n");
      const api = await load(await compile(source, { ir: true, target, fileName: "programs.js" }));
      const got = names.map((name, index) => [name, String(api[`p${index}`]!())]);
      expect(got).toEqual(names.map((name) => [name, String(new Function(`"use strict"; ${PROGRAMS[name]}`)())]));
    },
    90_000,
  );

  it("keeps a number function a plain export, also in a program without a start", async () => {
    const source = "export function code(n: number): number { return String.fromCharCode(97 + n).charCodeAt(0); }";
    const { binary } = await compile(source, { ir: true });
    const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
    expect((instance.exports as Api).code!(2)).toBe(99);
  });

  it("calls a value in a program that makes no function", async () => {
    const source =
      'function p(o) { return "" + o.zz?.(); }\nexport function ok(): number { return p({ v: 3 }) === "undefined" ? 1 : 0; }';
    expect((await load(await compile(source, { ir: true }))).ok!()).toBe(1);
  });

  it("compiles several TypeScript files", async () => {
    const files = {
      "main.ts":
        'import { up, type T } from "./lib/up.ts";\nenum E { A = 3 }\nexport function f(t: T) { return up(t) + E.A; }',
      "lib/up.ts": "export interface T { s: string }\nexport function up(t: T) { return t.s.toUpperCase(); }",
    };
    const api = await load(await compileMulti(files, "main.ts", { ir: true }));
    expect(api.f!({ s: "ab" })).toBe("AB3");
  });

  it("settles promises that hold promises", async () => {
    const source = "export async function f(s: string) { await null; return { inner: Promise.resolve(s) }; }";
    const api = await load(await compile(source, { ir: true }));
    expect(await (await api.f!("x")).inner).toBe("x");
  });

  it("warns about what stops the program or is left out", async () => {
    const source = "export function tag(s: string) { return String(/a{10001}/) + s; }\nexport const five = 5;";
    const result = await compile(source, { ir: true });
    const warnings = result.errors.filter(({ severity }) => severity === "warning").map(({ message }) => message);
    expect(warnings).toEqual([
      expect.stringContaining("'five'"),
      expect.stringContaining("throws an error when it is reached"),
    ]);
    const api = await load(result);
    expect(() => api.tag!("b")).toThrow(/^Not supported by js2: .* \(input\.ts:1:\d+\)$/);
  });

  it.each(["standalone", "linear"] as const)(
    "(#9057) unsupported code throws at its place in the TypeScript source: %s",
    async (target) => {
      const source = `interface Options { fast: boolean }

export function parse(o: Options): string {
  if (o.fast) return String(/a{10001}/);
  return "slow";
}
export function caught(): string {
  try { return parse({ fast: true }); } catch (e) { return "caught " + (e as Error).message; }
}`;
      const result = await compile(source, { ir: true, target, fileName: "parse.ts" });
      expect(result.errors).toMatchObject([{ severity: "warning", file: "parse.ts", line: 4, column: 15 }]);
      const api = await load(result);
      const message = "Not supported by js2: RegExp literal has no provider (parse.ts:4:15)";
      expect(api.parse!({ fast: false })).toBe("slow");
      expect(() => api.parse!({ fast: true })).toThrow(message);
      expect(api.caught!()).toBe(`caught ${message}`);
    },
    60_000,
  );

  // A real gap would do until somebody closes it. So the export traps here as code does that reaches one.
  it("(#9057) names the IR path where a gap in its runtime still stops the program", async () => {
    // prettier-ignore
    const trapping = new Uint8Array([
      0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 4, 1, 0x60, 0, 0, 3, 2, 1, 0, 7, 5, 1, 1, 0x66, 0, 0, 10, 5, 1, 3, 0, 0, 0x0b,
    ]);
    const { f: trap } = new WebAssembly.Instance(new WebAssembly.Module(trapping)).exports;
    const result = await compile("export function gap(): string { return 'a'; }", { ir: true });
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    const exports = Object.fromEntries(
      Object.entries(instance.exports).map(([name, value]) => [name, name.endsWith("_gap") ? trap! : value]),
    );
    const api = wrapCompiledExports(result, exports as WebAssembly.Exports) as Api;
    expect(() => api.gap!()).toThrow("the IR path cannot compile yet");
  });

  it("(#9057) keeps the generated bridge out of the message", async () => {
    const source =
      "class R extends RegExp { exec(_: string) { return null; } }\n" +
      'export function text(x: any): string { return String(x.split(new R("b"))); }';
    const api = await load(await compile(source, { ir: true }));
    expect(() => api.text!("abc")).toThrow(/^Not supported by js2: (?!.*__js2b)/);
  });

  it("(#8903) writes a date of the host as text and as JSON", async () => {
    const source =
      "export function text(x: any): string { return String(x) + JSON.stringify(x); }\nexport const day = new Date(0);";
    const api = await load(await compile(source, { ir: true }));
    const day = new Date(0);
    expect(api.text!(day)).toBe(String(day) + JSON.stringify(day));
  });

  it("reports TypeScript errors at their place", async () => {
    const source = '\nexport function f(): number { const x: number = "a"; return x; }';
    const result = await compile(source, { ir: true, checkTypes: true });
    expect(result.success).toBe(false);
    expect(result.errors[0]).toMatchObject({ code: 2322, line: 2, severity: "error" });
  });

  it.each<[string, CompileOptions, string[]]>([
    ["define", { define: { MODE: '"on"' } }, ["f"]],
    ["hostBridge off", { hostBridge: "off", define: { MODE: '"on"' } }, []],
  ])("honours %s", async (_label, options, exports) => {
    const source = "export function f(s) { return s.trim() + MODE; }";
    const result = await compile(source, { ...options, ir: true, fileName: "mode.js" });
    const names = WebAssembly.Module.exports(new WebAssembly.Module(result.binary as BufferSource));
    expect(names.filter(({ name }) => name.endsWith("_f")).length).toBe(exports.length);
    if (exports.length > 0) expect((await load(result)).f!("is ")).toBe("ison");
  });

  it("(#9027) hands a preference to the passes, not only to the optimizer", async () => {
    const source = `export function run() {
      const N = 12, a = [], b = [], c = [];
      for (let i = 0; i < 144; i++) { a.push(i % 7 + 0.5); b.push(i % 11 - 3); c.push(0); }
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) {
        let s = 0;
        for (let k = 0; k < N; k++) s += a[i * N + k] * b[k * N + j];
        c[i * N + j] = s;
      }
      return c[17];
    }`;
    const build = (options: CompileOptions) =>
      compile(source, { ...options, ir: true, optimize: false, fileName: "m.js" });
    const [balanced, compact] = [await build({}), await build({ prefer: "compact" })];
    expect(compact.binary.length).toBeLessThan(balanced.binary.length);
    expect((await load(compact)).run!()).toBe((await load(balanced)).run!());
  });

  it("exports functions of every form, also from files that hold nothing else", async () => {
    const files = {
      "main.ts": [
        'export { default as shout, twice, type Text } from "./lib.ts";',
        "export { Text as Plain, count as delete } from './lib.ts';",
        "export default (s: string) => s + '!';",
        "export function not(b: boolean) { return b === true ? 'yes' : 'no'; }",
        "export function rest(s: string, ...more: number[]) { return s + more.length; }",
      ].join("\n"),
      "lib.ts": [
        "export type Text = string;",
        "export default function (s: Text) { return s.toUpperCase(); }",
        "export function twice(s: Text) { return s + s; }",
        "export function count(on: boolean) { return on === true ? 7 : 8; }",
      ].join("\n"),
    };
    const result = await compileMulti(files, "main.ts", { ir: true });
    expect(result.errors).toEqual([]);
    const api = await load(result);
    expect([api.default!("a"), api.shout!("a"), api.twice!("a")]).toEqual(["a!", "A", "aa"]);
    expect([api.not!(true), api.not!(false), api.delete!(true)]).toEqual(["yes", "no", 7]);
    expect(api.rest!("a", 1, 2)).toBe("a2");
  });

  it("forgets the values of a call while a promise is still open", async () => {
    const source =
      "export function never() { return new Promise(() => {}); }\nexport function twice(s) { return s + s; }";
    const result = await compile(source, { ir: true, fileName: "open.js" });
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
    const api = wrapCompiledExports(result, instance) as Api;
    void api.never!();
    const held = (): number => (instance.exports as Api).__js2b_run_jobs!();
    const before = held();
    for (let call = 0; call < 20; call++) api.twice!("ab");
    expect(held()).toBe(before);
  });

  it("places the warning about QuickJS at the call in the TypeScript source", async () => {
    const source =
      "interface A { a: number }\n\nexport function run(code: string): A {\n  return new Function(code)();\n}";
    const { errors } = await compile(source, { ir: true });
    expect(errors).toEqual([expect.objectContaining({ severity: "warning", line: 4, file: "input.ts" })]);
  });

  it("does not blame the IR path for the program's own stack overflow", async () => {
    const source = "export function f(s: string): string { return f(s) + 1; }";
    const api = await load(await compile(source, { ir: true }));
    expect(() => api.f!("a")).toThrow(RangeError);
  });

  it.each<[string, Record<string, string>, CompileOptions]>([
    ["option 'wit'", { "a.ts": "export function f() {}" }, { wit: true }],
    [".cts files", { "a.ts": "export function f() {}", "b.cts": "export const q = 1;" }, {}],
    ["names with '__js2b_'", { "a.ts": "export function f(__js2b_values: number) {}" }, {}],
    ["names with '__js2b_'", { "a.ts": "export function f() {}", "__js2b_values.js": "export const q = 1;" }, {}],
  ])("refuses %s", async (what, files, options) => {
    const { success, errors } = await compileMulti(files, "a.ts", { ...options, ir: true });
    expect(success).toBe(false);
    expect(errors.map(({ message }) => message)).toEqual([expect.stringContaining(what)]);
  });

  it("is a flag of the command line", () => {
    const directory = mkdtempSync(join(tmpdir(), "js2-ir-"));
    writeFileSync(
      join(directory, "list.ts"),
      "export function n() { const a = [1]; a.push(...[2, 3]); return a.length; }",
    );
    execFileSync(process.execPath, [
      "--import",
      "tsx",
      resolve("src/cli.ts"),
      join(directory, "list.ts"),
      "--ir",
      "-o",
      directory,
    ]);
    const module = new WebAssembly.Module(readFileSync(join(directory, "list.wasm")));
    expect((new WebAssembly.Instance(module, {}).exports as Api).n!()).toBe(3);
  }, 60_000);
});
