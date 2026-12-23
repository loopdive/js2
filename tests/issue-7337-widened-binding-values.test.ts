// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compile, readStandaloneStdout } from "./equivalence/standalone-helpers.js";
import { NATIVE_STRING_MEMORY_READER } from "../src/shared/contracts/init-marshal-helpers.js";
import { readNativeStringMemory } from "../src/runtime/native-string-memory.js";

const PROGRAMS = [
  [
    "user helper name stays independent",
    "function __str_mem_read16() { return 0; } var x = 1; x = 'one'; console.log(x);",
    ["one"],
  ],
  [
    "combined issue repro",
    "var x = 1; x = 'one'; console.log(x); var s = 0; s += 'ab'; console.log(s); function f() { let y = 1; y = 'one'; return y; } console.log(f());",
    ["one", "0ab", "one"],
  ],
  ["number to string", "var x = 1; x = 'one'; console.log(x);", ["one"]],
  ["string compound assignment", "var s = 0; s += 'ab'; console.log(s);", ["0ab"]],
  ["inferred local return", "function f() { let y = 1; y = 'one'; return y; } console.log(f());", ["one"]],
  ["boolean tag", "var x = 1; x = true; console.log(x);", ["true"]],
  ["addition after string to number", "var t = 'a'; t = 5; console.log(t + 1);", ["6"]],
  ["parenthesized read", "var x = 1; x = 'one'; console.log((x));", ["one"]],
  ["alias read", "var x = 1; x = 'one'; var y = x; console.log(y);", ["one"]],
  ["local console", "function f() { let x = 1; x = 'one'; console.log(x); } f();", ["one"]],
  [
    "return forwarding",
    "function f() { let x = 1; x = 'one'; return x; } function g() { return f(); } console.log(g());",
    ["one"],
  ],
  [
    "ordered mixed values",
    "console.log(1); var x = 0; x = 'one'; console.log(x); console.log(true); console.log(2);",
    ["1", "one", "true", "2"],
  ],
  ["same type control", "var x = 1; x = 5; console.log(x + 1);", ["6"]],
] as const;

async function output(source: string, deferred: boolean, fileName = "input.js"): Promise<string[]> {
  const result = await compile(source, {
    fileName,
    allowJs: true,
    skipSemanticDiagnostics: true,
    deferTopLevelInit: deferred,
  });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  if (deferred) (instance.exports.__module_init as () => void)();
  return readStandaloneStdout(instance);
}

describe("GitHub #7077 — heterogeneous bindings retain their runtime values", () => {
  for (const deferred of [false, true]) {
    for (const [name, source, expected] of PROGRAMS) {
      it(`${name}, ${deferred ? "deferred" : "immediate"} initialization`, async () => {
        expect(await output(source, deferred)).toEqual(expected);
      });
    }
    it(`explicit TypeScript any, deferred=${deferred}`, async () => {
      expect(await output("var x: any = 1; x = 'one'; console.log(x);", deferred, "input.ts")).toEqual(["one"]);
    });
  }
});

it("uses the shared inferred return ABI in the IR producer", async () => {
  const result = await compile("function f() { let x = 1; x = 'one'; return x; } console.log(f());", {
    fileName: "input.js",
    skipSemanticDiagnostics: true,
    trackIrOutcomes: true,
    deferTopLevelInit: true,
  });
  expect(result.success).toBe(true);
  expect(result.irCompiledFuncs).toContain("f");
  expect(result.irPostClaimErrors ?? []).toEqual([]);
});

it.each(["memory export", "startup reader"] as const)("decodes UTF-16 chunks through the %s", (route) => {
  const expected = "ab𝒳\ud800".repeat(1200);
  const memory = new WebAssembly.Memory({ initial: 1 });
  const offset = 16;
  const units = new Uint16Array(memory.buffer, offset, expected.length);
  for (let index = 0; index < expected.length; index++) units[index] = expected.charCodeAt(index);
  const exports =
    route === "memory export"
      ? { __str_mem: memory }
      : { [NATIVE_STRING_MEMORY_READER]: (address: number) => new DataView(memory.buffer).getUint16(address, true) };
  expect(readNativeStringMemory(exports as unknown as Record<string, Function>, offset, expected.length)).toBe(
    expected,
  );
});
