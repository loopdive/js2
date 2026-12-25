// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9477) A quick build leaves out the passes over the finished module, but nothing its host needs, and computes the same.
import { describe, expect, it } from "vitest";
import { type CompileOptions, compile } from "../src/index.js";
import { runWasiCommand } from "./helpers/wasi-command.js";

const PROGRAM = `
class Point { x: number; y: number; constructor(x: number, y: number) { this.x = x; this.y = y; } sum() { return this.x + this.y; } }
const points: Point[] = [];
for (let i = 0; i < 20; i++) points.push(new Point(i, i * 2));
const texts = points.map((p) => \`\${p.sum()}\`).filter((t) => t.length > 1);
let caught = "";
try { (undefined as any).missing; } catch (error) { caught = (error as Error).constructor.name; }
`;

describe("#9477 a quick build", () => {
  it.each(["standalone", "linear"] as const)("computes the same with %s", async (target) => {
    const source = `${PROGRAM} export function run(): number { return texts.length * 100 + Number(texts[3]) + caught.length; }`;
    const build = async (options: CompileOptions) => {
      const { binary, errors } = await compile(source, { target, ir: true, ...options });
      expect(errors.filter(({ severity }) => severity === "error")).toEqual([]);
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
      return { binary, answer: (exports.run as () => number)() };
    };
    const [usual, quick] = [await build({}), await build({ prefer: "quick-build" })];
    expect(usual.answer).toBe(1630);
    expect(quick.answer).toBe(1630);
    expect(quick.binary).not.toEqual(usual.binary);
  });

  it("is still a WASI command", async () => {
    const source = `${PROGRAM} console.log(texts.join(), caught); console.error("end"); throw new RangeError("boom");`;
    const usual = await runWasiCommand(source);
    expect(usual).toMatchObject({ err: "end\nRangeError: boom\n", status: 1 });
    expect(await runWasiCommand(source, { compile: { prefer: "quick-build" } })).toEqual(usual);
  });

  it("still counts the property reads it is asked to count", async () => {
    const source = "const o: any = { a: 1 }; export function read(k: string): number { return o[k]; }";
    const propertyReadProfiling = { mode: "instrument" } as const;
    const { binary } = await compile(source, { ir: true, prefer: "quick-build", propertyReadProfiling });
    const names = WebAssembly.Module.exports(new WebAssembly.Module(binary as BufferSource)).map(({ name }) => name);
    expect(names).toContain("__js2_pgo_read_count");
  });

  it("still asks its host for the time", async () => {
    const source = "export function now(): number { return Date.now(); }";
    const { binary } = await compile(source, { target: "standalone", ir: true, prefer: "quick-build" });
    const module = new WebAssembly.Module(binary as BufferSource);
    const usual = await compile(source, { target: "standalone", ir: true });
    expect(WebAssembly.Module.imports(module)).toEqual(
      WebAssembly.Module.imports(new WebAssembly.Module(usual.binary as BufferSource)),
    );
    const { exports } = new WebAssembly.Instance(module, { env: { __date_now: () => 1234 } });
    expect((exports.now as () => number)()).toBe(1234);
  });
});
