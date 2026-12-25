// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9352) Linear memory gives back the values that crossed for a call, and nothing that the program still holds. */
import { JSDOM } from "jsdom";
import { beforeAll, describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";
import { buildCompiledImports, wrapCompiledExports } from "../src/runtime.js";
import { TEXT_MEMORY } from "../src/shared/contracts/text-copy-abi.js";
import { VALUE_BRIDGE_PREFIX } from "../src/shared/contracts/value-bridge-abi.js";

type Api = Record<string, (...args: any[]) => any>;

const PROGRAM = `
const kept = [];
let last = "none";
const button = document.createElement("button");
export function same(value) { return value; }
export function fail(text) { throw new RangeError(text); }
export function keep(value) { kept.push(value); return kept.length; }
export function keptAt(index) { return kept[index]; }
export function remember(text) { const before = last; last = text; return before; }
export function resolved(text) { return Promise.resolve({ text }); }

document.body.appendChild(button);
/** Holds new objects while the page calls the program, and links them to newer ones afterwards. */
function around(label) {
  const before = [];
  for (let i = 0; i < 50; i++) before.push({ name: label + i, next: undefined });
  button.click();
  for (let i = 0; i < 50; i++) before[i].next = { name: "after " + label + i };
  button.click();
  return before.map(({ name, next }) => name + "/" + next.name).join();
}
/** A loop that gives back the memory of its passes while the page calls the program. */
function loop(label) {
  let last = "";
  for (let i = 0; i < 4000; i++) {
    const parts = [label, i, { i }];
    last = parts[0] + parts[1] + parts[2].i;
    if (i % 1000 === 999) button.click();
  }
  return last;
}
export function loopText(label) { return loop(label); }
export function loopNumber(n: number): number { return loop("n" + n).length; }
export function aroundText(label) { return around(label); }
export function aroundNumber(n: number): number { return around("n" + n).length; }
`;

describe("#9352 values that crossed on linear memory", () => {
  let result: CompileResult;
  beforeAll(async () => {
    result = await compile(PROGRAM, {
      fileName: "program.ts",
      ir: true,
      target: "linear",
      skipSemanticDiagnostics: true,
    });
    expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  }, 60_000);

  function load() {
    const root = new JSDOM("<main></main>").window.document.querySelector("main")!;
    const imports = buildCompiledImports(result, {}, { domRoot: root });
    const module = new WebAssembly.Module(result.binary as BufferSource);
    const instance = new WebAssembly.Instance(module, imports as unknown as WebAssembly.Imports);
    imports.setInstance!(instance);
    const memory = instance.exports[VALUE_BRIDGE_PREFIX + TEXT_MEMORY] as WebAssembly.Memory;
    return {
      api: wrapCompiledExports(result, instance) as Api,
      button: root.querySelector("button")!,
      bytes: () => memory.buffer.byteLength,
    };
  }

  const LONG = "0123456789abcdef".repeat(1024);

  it("needs no more memory for the hundredth call than for the tenth", () => {
    const { api, bytes } = load();
    const round = (index: number): void => {
      const value = { text: LONG + index, list: [index, LONG, { "": null }] };
      expect(api.same!(LONG + index)).toBe(LONG + index);
      expect(api.same!(value)).toEqual(value);
      expect(() => api.fail!(LONG)).toThrow(new RangeError(LONG));
    };
    for (let index = 0; index < 10; index++) round(index);
    const before = bytes();
    for (let index = 10; index < 200; index++) round(index);
    expect(bytes()).toBe(before);
  });

  it("keeps what the program holds", () => {
    const { api } = load();
    const values = Array.from({ length: 200 }, (_, index) => ({ name: `value ${index}`, list: [index, `${index}`] }));
    values.forEach((value, index) => {
      expect(api.keep!(value)).toBe(index + 1);
      expect(api.remember!(`text ${index}`)).toBe(index === 0 ? "none" : `text ${index - 1}`);
      api.same!(LONG);
    });
    values.forEach((value, index) => expect(api.keptAt!(index)).toEqual(value));
  });

  it("keeps what a promise answers later, between other calls", async () => {
    const { api } = load();
    const promises = Array.from({ length: 20 }, (_, index) => {
      const promise = api.resolved!(`later ${index}`);
      expect(api.same!(LONG)).toBe(LONG);
      return promise;
    });
    for (const [index, promise] of promises.entries()) {
      expect(await promise).toEqual({ text: `later ${index}` });
      expect(api.same!(`now ${index}`)).toBe(`now ${index}`);
    }
  });

  it("keeps what a waiting call of the program holds when the page calls the program", () => {
    const { api, button } = load();
    let calls = 0;
    button.addEventListener("click", () => {
      calls++;
      expect(api.same!([LONG, { calls }])).toEqual([LONG, { calls }]);
      expect(api.remember!(`call ${calls}`)).toBe(calls === 1 ? "none" : `call ${calls - 1}`);
    });
    const expected = (label: string): string =>
      Array.from({ length: 50 }, (_, index) => `${label}${index}/after ${label}${index}`).join();
    for (let round = 0; round < 20; round++) {
      expect(api.aroundText!(`round ${round} `)).toBe(expected(`round ${round} `));
      expect(api.aroundNumber!(round)).toBe(expected(`n${round}`).length);
    }
    expect(calls).toBe(80);
  });

  it("keeps what the page's calls store while a loop is running", () => {
    const { api, button } = load();
    const stored: unknown[] = [];
    button.addEventListener("click", () => {
      stored.push({ text: `stored ${stored.length}`, list: [stored.length] });
      expect(api.keep!(stored.at(-1))).toBe(stored.length);
    });
    for (let round = 0; round < 5; round++) {
      expect(api.loopText!(`round ${round} `)).toBe(`round ${round} 39993999`);
      expect(api.loopNumber!(round)).toBe("n039993999".length);
      api.same!(LONG);
    }
    expect(stored).toHaveLength(40);
    stored.forEach((value, index) => expect(api.keptAt!(index)).toEqual(value));
  }, 20_000);
});
