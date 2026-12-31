// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile } from "../src/index.js";

it("emits actual parameter binding scaffolds with source maps enabled", async () => {
  const result = await compile(
    `function subject(): number { return 0; }
    subject.equal = function (a, b) { return a === b; };
    export function run(): number { return subject.equal(1, 1) ? 1 : 0; }`,
    { target: "standalone", sourceMap: true, skipSemanticDiagnostics: true, deferTopLevelInit: true },
  );
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  expect(typeof result.sourceMap).toBe("string");
  expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  expect(typeof instance.exports.__module_init).toBe("function");
  (instance.exports.__module_init as () => void)();
  expect((instance.exports.run as () => number)()).toBe(1);
}, 35_000);
