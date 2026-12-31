import { resolve } from "node:path";
import { describe, it, expect } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";
import { ts } from "../src/ts-api.js";

/** Type-check the emitted file and a separate consumer, including unused @ts-expect-error directives. */
function checkConsumer(dts: string, consumer: string): void {
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    types: [],
    target: ts.ScriptTarget.ES2022,
    lib: ["lib.es2022.d.ts"],
    skipDefaultLibCheck: true,
  };
  const files = new Map([
    [resolve("calls.d.ts"), dts],
    [resolve("consumer.ts"), consumer],
  ]);
  const host = ts.createCompilerHost(options);
  const program = ts.createProgram([...files.keys()], options, {
    ...host,
    fileExists: (name) => files.has(name) || host.fileExists(name),
    getSourceFile(name, language, onError) {
      const source = files.get(name);
      return source === undefined
        ? host.getSourceFile(name, language, onError)
        : ts.createSourceFile(name, source, language);
    },
  });
  expect(ts.getPreEmitDiagnostics(program).map(({ messageText }) => messageText)).toEqual([]);
}

describe(".d.ts generation", () => {
  it.each(["standalone", "linear"] as const)("describes calls through the %s wrapper (#10342)", async (target) => {
    const result = await compile(
      `
      export function typed(a: number, b: number): number { return a + b; }
      export function inferred(a: number, b: number) { return a * b; }
      export const arrow = (n: number) => n + 4;
      export function defaulted(x: number = 5, y: number = 3): number { return x * 10 + y; }
      export function rest(...args: number[]): number { return args.length; }
      export function before(x: number = 5, y: number) { return x + y; }
      export function positive(n: number) { return n > 0; }
      export function mixed(n: number) { return n ? 1 : "no"; }
      const twice = async (x: number) => x * 2;
      export { twice as later, inferred as class };
    `,
      { fileName: "calls.ts", target },
    );
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, result.importObject);
    const api = wrapCompiledExports(result, instance);
    expect([api.typed(2, 3), api.inferred(7, 7), api.arrow(7), api.defaulted(), api.rest(1, 2)]).toEqual([
      5, 49, 11, 53, 2,
    ]);
    await expect(api.later(3)).resolves.toBe(6);
    expect(api.class(4, 5)).toBe(20);
    expect(api.mixed(0)).toBe("no");
    checkConsumer(
      result.dts,
      `
      import { typed, inferred, arrow, defaulted, rest, before, later, class as mul, positive, mixed } from "./calls.js";
      const numbers: number[] = [typed(2, 3), inferred(7, 7), arrow(7), defaulted(), defaulted(1), rest(), rest(1, 2), before(undefined, 2)];
      const answer: Promise<number> = later(3);
      const product: number = mul(4, 5);
      const flag: boolean = positive(-1);
      // @ts-expect-error The predicate returns a boolean.
      const other: string = positive(1);
      // @ts-expect-error The numeric fast path does not cover every return.
      const wrong: number = mixed(0);
      // @ts-expect-error The product is numeric.
      const text: string = inferred(7, 7);
      // @ts-expect-error The arrow accepts numbers.
      arrow("7");
      // @ts-expect-error All rest elements must be numbers.
      rest(1, "2");
      // @ts-expect-error Only trailing defaults allow omission.
      before(2);
      // @ts-expect-error The local name was not exported.
      import { twice } from "./calls.js";
    `,
    );
  });

  it("uses unknown when a JavaScript export gives no type information", async () => {
    const result = await compile("export const echo = x => x", { fileName: "echo.js" });
    expect(result.success, JSON.stringify(result.errors)).toBe(true);
    expect(result.dts).toContain("export declare function echo(x: unknown): unknown;");
  });

  it("generates export interface for simple functions", async () => {
    const result = await compile(`
      export function add(a: number, b: number): number {
        return a + b;
      }
      export function isEven(n: number): boolean {
        return n === 0;
      }
    `);
    expect(result.success).toBe(true);
    expect(result.dts).toContain("export declare function add(a: number, b: number): number;");
    expect(result.dts).toContain("export declare function isEven(n: number): boolean;");
  });

  it("generates import interface", async () => {
    const result = await compile(`
      export function main(): void {
        console.log(42);
        console.log(true);
      }
    `);
    expect(result.success).toBe(true);
    expect(result.dts).toContain("export declare function main(): void;");
  });

  it("maps non-primitive types to any in exports", async () => {
    const result = await compile(`
      interface Camera { left: number }
      export function update(camera: Camera): void {
        camera.left = -10;
      }
    `);
    expect(result.success).toBe(true);
    expect(result.dts).toContain("camera: any");
  });

  it("is empty on compilation failure", async () => {
    const result = await compile(`this is not valid typescript {{{`);
    expect(result.success).toBe(false);
    expect(result.dts).toBe("");
  });
});
