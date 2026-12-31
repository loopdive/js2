// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9181) What JavaScript sees of a program compiled with `ir: true`: its errors, its promise jobs and its shape. */
import { describe, expect, it } from "vitest";
import { compile, type CompileOptions } from "../src/index.js";
import { moduleExceptionToHost, wrapCompiledExports } from "../src/runtime.js";

async function load(source: string, options: CompileOptions = {}) {
  const result = await compile(source, { ir: true, target: "standalone", ...options });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return { result, exports: instance.exports as Record<string, any>, api: wrapCompiledExports(result, instance) };
}

const thrownBy = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error("nothing was thrown");
};

function printed({ __stdout_prepare: open, __stdout_char: unit }: Record<string, any>): string {
  return Array.from({ length: open() }, (_, index) => String.fromCharCode(unit(index))).join("");
}

describe.each(["standalone", "linear"] as const)("#9181, #9543 what a function throws on %s", (target) => {
  it.each([
    ["an error", 'throw new TypeError("bad " + 1);', TypeError, "TypeError: bad 1"],
    ["a class of its own", 'class E extends Error { name = "E"; } throw new E("own");', Error, "E: own"],
    ["an error whose name is no text", 'class E extends Error { name: any = 5; } throw new E("m");', Error, "Error: m"],
    ["a name of the host", 'const e = new Error("m"); e.name = "DOMException"; throw e;', Error, "DOMException: m"],
    ["the runtime's error", "const o: any = null; o.x;", TypeError, /^TypeError: ./],
  ])("throws %s with its name and message", async (_label, body, type, text) => {
    const { api } = await load(`export function main(): void { ${body} }`, { target });
    const error = thrownBy(() => api.main());
    expect(error).toBeInstanceOf(type);
    expect(String(error)).toMatch(text);
  });

  it("throws a string or an object as itself, and an error for what JavaScript cannot read", async () => {
    const source = 'export function f(a: number): void { if (a > 0) throw "text"; if (a < 0) throw ""; throw { a }; }';
    const { api } = await load(source, { target });
    expect(thrownBy(() => api.f(1))).toBe("text");
    expect(thrownBy(() => api.f(-1))).toBe("");
    expect(thrownBy(() => api.f(0))).toEqual({ a: 0 });
    const { api: bare } = await load(source, { target, hostBridge: "off" });
    expect(String(thrownBy(() => bare.f(0)))).toBe("Error: The program threw a value that JavaScript cannot read");
  });

  it("exports no reader where nothing can throw", async () => {
    const { exports } = await load("export function f(a: number): number { return a + 1; }", { target });
    expect(Object.keys(exports)).toEqual(["f"]);
  });

  it("can run its start after the instance exists, so that an error there has a text", async () => {
    const { exports } = await load('console.log("a"); throw new RangeError("top");', {
      target,
      deferTopLevelInit: true,
    });
    expect(String(moduleExceptionToHost(thrownBy(exports.__module_init), exports))).toBe("RangeError: top");
    expect(printed(exports)).toBe("a\n");
  });
});

describe("#9181 a function of numbers with `ir: true`", () => {
  it("runs the promise jobs that the call queued before it answers", async () => {
    const { exports } = await load(
      `async function log() { await 0; console.log("after"); }
      export function main(): number { log(); console.log("end"); return 3; }`,
    );
    expect(exports.main()).toBe(3);
    expect(printed(exports)).toBe("end\nafter\n");
  });

  it("settles a promise that a later call of a number function resolves", async () => {
    const { api } = await load(
      `let done: () => void = () => {};
      export async function main(): Promise<string> { await new Promise<void>((resolve) => { done = resolve; }); return "done"; }
      export function finish(): void { done(); }`,
    );
    const answer = api.main();
    await new Promise((resolve) => setTimeout(resolve, 5));
    api.finish();
    expect(await answer).toBe("done");
  });

  it("runs them also when the call throws", async () => {
    const { api, exports } = await load(
      `export function main(): void { Promise.resolve(1).then(() => console.log("job")); throw new Error("t"); }`,
    );
    expect(String(thrownBy(() => api.main()))).toBe("Error: t");
    expect(printed(exports)).toBe("job\n");
  });
});

describe("#9181 the start of a program with `ir: true`", () => {
  it.each([
    ["export function main(): void {}", true, false],
    ["export async function main(): Promise<void> {}", true, false],
    ["console.log(1);", false, true],
    ["export class A { static { console.log(1); } }", false, true],
  ])("tells what the source has: %s", async (source, hasMain, hasTopLevelStatements) => {
    const result = await compile(source, { ir: true, target: "standalone" });
    expect(result).toMatchObject({ hasMain, hasTopLevelStatements });
  });
});
