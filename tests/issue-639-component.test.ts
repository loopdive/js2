// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { componentWit, transpile } from "@bytecodealliance/jco";
import { describe, expect, it } from "vitest";
import { compile, compileMulti } from "../src/index.js";

// Execute the actual component through jco, including canonical lowering and lifting.
async function instantiate(component: Uint8Array) {
  const { files } = await transpile(component, { name: "test", instantiation: "async", base64Cutoff: 0 });
  const url = "data:text/javascript;base64," + Buffer.from(files["test.js"]).toString("base64");
  const bindings = await import(/* @vite-ignore */ url);
  return bindings.instantiate((file: string) => WebAssembly.compile(files[file]), {});
}

// Extraction assigns root:component/root. Everything in the world must match.
function surface(wit: string) {
  return wit.slice(wit.indexOf("{")).replace(/\s+/g, "");
}

describe("Component Model on the IR path", () => {
  it("uses one checked world for WIT and the component, keeping the core usable", async () => {
    const source = `
      export interface Point { x: number; isReady: boolean; title: string }
      export function nextPoint(p: Point): Point { return {x:p.x+1, isReady: !p.isReady, title:p.title+"!"}; }
      export function echo(text: string): string {return text}
      export function plusOne(n: number): number {return n+1}
      export function isBig(n: number, x: boolean): boolean {return n>10 && x}
      export function reverse(a: number[]): number[] {return a.reverse()}
      export function maybe(s: string|null): string|null {return s}
      export function optionBool(a: boolean | undefined): boolean | undefined {return a}
      export function nested(a: Point[]): Point[] { return a }
      export function empty(): void {}
    `;
    const wit = { packageName: "example:test@1.2.3", worldName: "api" };
    const result = await compile(source, { component: true, wit });
    expect(result.errors).toEqual([]);
    expect(result.wit).toContain("package example:test@1.2.3;");
    expect(result.wit).toContain("world api {");
    expect(result.wit).toContain("export next-point: func(p: point) -> point;");
    expect(surface(await componentWit(result.component!))).toBe(surface(result.wit!));
    const plain = await compile(source, { ir: true, wit });
    expect(plain.wit).toBe(result.wit);
    expect(plain.component).toBeUndefined();
    expect(Buffer.from(plain.binary).equals(Buffer.from(result.binary))).toBe(true);
    expect(WebAssembly.validate(result.binary as BufferSource)).toBe(true);
    const api = await instantiate(result.component!);
    expect(api.plusOne(3.5)).toBe(4.5);
    expect(api.isBig(16, true)).toBe(true);
    expect(api.isBig(17, false)).toBe(false);
    expect(api.empty()).toBeUndefined();
    for (const text of ["", "a\0😊中", "ü".repeat(46000), "after growth"]) expect(api.echo(text)).toBe(text);
    expect([...api.reverse(new Float64Array([2, 4, 8]))]).toEqual([8, 4, 2]);
    for (const s of [undefined, "", "hello"]) expect(api.maybe(s)).toBe(s);
    for (const b of [undefined, true, false]) expect(api.optionBool(b)).toBe(b);
    const p = { x: 3, isReady: true, title: "Test" };
    expect(api.nextPoint(p)).toEqual({ x: 4, isReady: false, title: "Test!" });
    expect(api.nested([p, p])).toEqual([p, p]);
    expect(api.nested([])).toEqual([]);
  }, 90000);

  it("preserves absent numeric results, narrow implementations and thrown exceptions", async () => {
    const source = `
      export function maybe(x: number): number | undefined { return x < 0 ? undefined : x }
      export function present(x: number): number | null { return x }
      export function echo(s: string): string { if (s === "fail") throw new Error(s); return s }
    `;
    const result = await compile(source, { component: true });
    expect(result.errors).toEqual([]);
    const exportsOf = (binary: Uint8Array) =>
      WebAssembly.Module.exports(new WebAssembly.Module(binary as BufferSource)).map(({ name }) => name);
    const plain = await compile(source);
    expect(plain.success).toBe(true);
    expect(exportsOf(result.binary)).toEqual(expect.arrayContaining(exportsOf(plain.binary)));
    const api = await instantiate(result.component!);
    expect(api.maybe(0)).toBe(0);
    expect(api.maybe(-1)).toBeUndefined();
    expect(api.maybe(3)).toBe(3);
    expect(api.present(4)).toBe(4);
    expect(api.echo("ok")).toBe("ok");
    expect(() => api.echo("fail")).toThrow(WebAssembly.RuntimeError);
  }, 90000);

  it("joins variant payload slots and orders ok before err for WIT results", async () => {
    const result = await compile(
      `
      export type Choice = {tag:"empty"} | {tag:"num",val:number} | {tag:"text",val:string} | {tag:"flag",val:boolean}
      export function echoChoice(input:Choice):Choice {return input}
      export type Reply = {tag:"err", val: string} | {tag:"ok",val:number}
      export function reply(input:Reply):Reply {return input}
      export function getReply(x:number):Reply {return x<0 ? {tag:"err",val:"negative"} : {tag:"ok", val:x}}
    `,
      { component: true },
    );
    expect(result.errors).toEqual([]);
    expect(result.wit).toContain("variant choice {");
    expect(result.wit).toContain("result<f64, string>");
    expect(surface(await componentWit(result.component!))).toBe(surface(result.wit!));
    const api = await instantiate(result.component!);
    for (const choice of [
      { tag: "empty" },
      { tag: "num", val: -3.5 },
      { tag: "text", val: "a😊" },
      { tag: "flag", val: true },
    ])
      expect(api.echoChoice(choice)).toEqual(choice);
    expect(api.reply({ tag: "ok", val: 11 })).toBe(11);
    expect(() => api.getReply(-1)).toThrow("negative");
    expect(api.getReply(5)).toBe(5);
  }, 90000);

  it("supports re-exports, escaped WIT names, and the 16-flat-parameter cutoff", async () => {
    const params = Array.from({ length: 17 }, (_, i) => "x" + i + ":number").join(", ");
    const result = await compileMulti(
      {
        "lib.ts": `export function f(${params}): number { return x0 + x16; }`,
        "entry.ts": 'export { f as list } from "./lib";',
      },
      "entry.ts",
      { component: true },
    );
    expect(result.errors).toEqual([]);
    expect(result.wit).toContain("export %list: func(");
    const api = await instantiate(result.component!);
    expect(api.list(...Array.from({ length: 17 }, (_, i) => i + 1))).toBe(18);
  });

  it("adapts a Preview 1 command and reports its real Preview 2 interfaces", async () => {
    const result = await compile('export function main(): void { console.log("ready") }', {
      target: "wasi",
      component: true,
    });
    expect(result.errors).toEqual([]);
    expect(result.wit).toBe(await componentWit(result.component!));
    expect(result.wit).toContain("import wasi:cli/stdout@");
    expect(result.wit).toContain("export wasi:cli/run@");
    expect(result.wit).not.toContain("wasi_snapshot_preview1");
  });

  it.each([
    ["export function f(x: any, y:number): number {return y}", "f.x"],
    ["export function f(x: string | number): void {}", "f.x"],
    ["export function f(x?: number): void {}", "fixed"],
    ["export function fooBar() {} export function foo_bar() {}", "foo-bar"],
    ["export interface R { child:R } export function use(r:R):void {}", "Recursive"],
    ["export const n = 1", "'n'"],
    ["export async function f(): Promise<number> { return 1 }", "Unsupported"],
  ])("rejects incomplete worlds for %s", async (source, reason) => {
    const result = await compile(source, { component: true });
    expect(result.success).toBe(false);
    expect(result.errors[0]?.message).toContain(reason);
    expect(result.binary.length).toBe(0);
    expect(result.component).toBeUndefined();
  });

  it.each([
    [{ libraryLink: "dynamic" as const }, "separate"],
    [{ target: "linear" as const }, "--target standalone"],
    [{ regExpLink: "separate" as const }, "separate"],
    [{ wit: { packageName: "bad/name:pkg" } }, "Invalid WIT package"],
    [{ target: "wasi" as const, wit: { worldName: "abc" } }, "its own WIT"],
  ] as const)("refuses incompatible requests %o", async (options, message) => {
    const result = await compile("export function f(): void {}", { ...options, component: true });
    expect(result.success).toBe(false);
    expect(result.errors[0]?.message).toContain(message);
    expect(result.component).toBeUndefined();
  });

  it("writes the component at the usual CLI path, without core-only sidecars", async () => {
    const dir = mkdtempSync(join(tmpdir(), "js2-component-"));
    try {
      const file = join(dir, "math.ts");
      writeFileSync(file, "export function addOne(n: number): number { return n+1 }");
      execFileSync(process.execPath, [
        "--import",
        "tsx",
        resolve("src/cli.ts"),
        file,
        "--component",
        "--wit-package",
        "demo:math",
        "--out",
        dir,
        "--quiet",
      ]);
      const bytes = readFileSync(join(dir, "math.wasm"));
      expect(await componentWit(bytes)).toContain("export add-one: func(n: f64) -> f64;");
      expect(readFileSync(join(dir, "math.wit"), "utf8")).toContain("package demo:math;");
      expect(readdirSync(dir)).not.toContain("math.imports.js");
      expect(readdirSync(dir)).not.toContain("math.d.ts");
      expect((await instantiate(bytes)).addOne(2)).toBe(3);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90000);
});
