// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9300, #9314) On the IR path a string crosses between JavaScript and the module as several code units per call with
 * WasmGC, and through the memory at once with linear memory.
 */
import { describe, expect, it, vi } from "vitest";
import { compile } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";
import { TEXT_PACK } from "../src/shared/contracts/value-bridge-abi.js";

const PROGRAM = `
export function same(x) { return x; }
export function count(text) { return text.length; }
export function join(a, b) { return a + "-" + b; }
export function reversed(text) { return text.split("").reverse().join(""); }
export function middle(text) { return text.slice(2, -2).slice(1); }
export function big(text) { return BigInt(text) + 1n; }
`;

const TEXTS = [
  "",
  "a",
  "ab",
  "abc",
  "abcd",
  "\u0000\uffff\u0000\uffff",
  // A lone half of a surrogate pair at each place of a pack, and a byte order mark.
  "\ud800bc\udc00",
  "a\ud800c",
  "ab\udfff",
  "\ufeffabc\ufffe",
  "\u{1f600}".repeat(2 * TEXT_PACK),
  // Around the length that the driver turns into a string at once.
  ...[-1, 0, 1, TEXT_PACK + 1].map((more) => "x\u4e00z\uabcd".repeat(1024).slice(0, 1024 * TEXT_PACK + more)),
  "0123456789".repeat(5000),
];

it("#9314 tells any embedder where a string lies in linear memory", async () => {
  const result = await compile(PROGRAM, { fileName: "program.js", ir: true, target: "linear" });
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  const helpers = instance.exports as Record<string, any>;
  const units = (length: number, at: number) => new Uint16Array(helpers.__js2b_memory.buffer, at, length);

  const text = "h\u00e9\ud800";
  helpers.__js2b_begin();
  units(3, helpers.__js2b_text_create(3)).set([0x68, 0xe9, 0xd800]);
  const copy = helpers.__js2b_call_any_join(2, helpers.__js2b_text_end(), helpers.__js2b_text_end());
  const length = helpers.__js2b_text_open(copy);
  expect(length).toBe(7);
  expect(String.fromCharCode(...units(length, helpers.__js2b_text_address()))).toBe(`${text}-${text}`);
  helpers.__js2b_release(0);
});

describe.each(["standalone", "linear"] as const)("#9300 strings across the boundary: %s", (target) => {
  const loaded = (async () => {
    const result = await compile(PROGRAM, { fileName: "program.js", ir: true, target });
    expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
    const module = await WebAssembly.compile(result.binary as BufferSource);
    const calls: Record<string, number> = {};
    const instance = await WebAssembly.instantiate(module, {});
    const exports = Object.fromEntries(
      Object.entries(instance.exports).map(([name, value]) => [
        name,
        typeof value !== "function"
          ? value
          : Object.defineProperty(
              (...args: unknown[]) => {
                calls[name] = (calls[name] ?? 0) + 1;
                return value(...args);
              },
              "length",
              { value: value.length },
            ),
      ]),
    );
    const api = wrapCompiledExports(result, exports as WebAssembly.Exports) as Record<
      string,
      (...args: unknown[]) => unknown
    >;
    return { api, calls, module, result };
  })();

  it("keeps every code unit", async () => {
    const { api } = await loaded;
    for (const text of TEXTS) {
      expect(api.same!(text)).toBe(text);
      expect(api.count!(text)).toBe(text.length);
      expect(api.middle!(text)).toBe(text.slice(2, -2).slice(1));
      expect(api.reversed!(text)).toBe(text.split("").reverse().join(""));
    }
  });

  it("carries a string that needs more memory, also without a decoder for it", async () => {
    const { module, result } = await loaded;
    vi.stubGlobal(
      "TextDecoder",
      class {
        constructor() {
          throw new RangeError("only utf-8");
        }
      },
    );
    const { same } = wrapCompiledExports(result, new WebAssembly.Instance(module, {}).exports) as {
      same(text: string): string;
    };
    vi.unstubAllGlobals();
    const long = "0123456789abcdef".repeat(1 << 16);
    expect(same(long) === long).toBe(true);
  });

  it("keeps two strings apart, and those inside objects", async () => {
    const { api } = await loaded;
    expect(api.join!("first", "second one")).toBe("first-second one");
    const value = { "a key": ["", "x", { "": "yz" }], "\ud800": "abcd" };
    expect(api.same!(value)).toEqual(value);
    expect(api.big!("123456789012345678901234567890")).toBe(123456789012345678901234567891n);
  });

  it("carries several code units per call and imports nothing", async () => {
    const { api, calls, module } = await loaded;
    expect(WebAssembly.Module.imports(module)).toEqual([]);
    for (const name of Object.keys(calls)) delete calls[name];
    api.same!("x".repeat(300 * TEXT_PACK));
    const text = Object.entries(calls).filter(([name]) => name.includes("text"));
    expect(text.reduce((sum, [, count]) => sum + count, 0)).toBeLessThan(target === "linear" ? 10 : 2 * 300 + 10);
  });
});

it.each(["unit_at", "run_realm_jobs"])("#9300 leaves a program's own function __js2b_%s alone", async (name) => {
  const source = `function __js2b_${name}(a: number, b: number) { return a + b; }
export function f(a: number, b: number): number { return __js2b_${name}(a, b); }`;
  const result = await compile(source, { fileName: "program.ts", target: "standalone" });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  expect((instance.exports.f as (a: number, b: number) => number)(2, 3)).toBe(5);
});
