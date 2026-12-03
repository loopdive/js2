// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { compile, compileMulti, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

const options = (fileName: string) => ({ ...runnerOptions(), fileName, scriptGoal: false });

function moduleInit(result: Awaited<ReturnType<typeof compile>>): () => void {
  expect(requiredPreparedEmission(result), result.errors.map(({ message }) => message).join("\n")).toBeDefined();
  const module = new WebAssembly.Module(result.binary);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const exports = instantiatePreparedArtifact(result).instance.exports;
  expect(exports.__module_init).toBeTypeOf("function");
  return exports.__module_init as () => void;
}

it("owns a module array var from its hoisted undefined through aliased mutation and reassignment", async () => {
  const result = await compile(
    `if (entries !== undefined) throw 10;
     var entries = [2, 4];
     function shadow() { var entries = 9; return entries; }
     function mutate() { var alias = entries; alias[1] = 9; }
     mutate();
     if (entries[1] !== 9 || shadow() !== 9) throw 11;
     entries = [3];
     if (entries[0] !== 3) throw 12;
     export {};`,
    options("entry.mjs"),
  );
  moduleInit(result)();
});

it("seeds a module string var before storing and reading its Unicode literal", async () => {
  const source = `if (typeof chars !== "undefined") throw 10;
     var chars = "\u200c\xb7";
     if ("[" + chars + "]" !== EXPECTED) throw 11;
     chars = "xy";
     if (chars !== "xy") throw 12;
     export {};`;
  const matching = await compile(source.replace("EXPECTED", '"[\u200c\xb7]"'), options("entry.mjs"));
  moduleInit(matching)();
  const mismatching = await compile(source.replace("EXPECTED", '"[wrong]"'), options("entry.mjs"));
  expect(moduleInit(mismatching)).toThrow(WebAssembly.Exception);
});

it("initializes a leaf module's private array before the typed importer runs", async () => {
  const result = await compileMulti(
    {
      "entry.ts": 'import { read } from "./leaf.mjs"; if (read() !== 4) throw 12;',
      "leaf.mjs": `if (entries !== undefined) throw 10;
      var entries = [2, 4];
      export function read() { return Number(entries[1]); }`,
    },
    "entry.ts",
    options("entry.ts"),
  );
  moduleInit(result)();
});

it.each([
  ["a lexical binding", "let entries = [2, 4]; if (entries[1] !== 4) throw 11; export {};"],
  ["an exported binding", "var entries = [2, 4]; export { entries };"],
  ["a module with a re-export dependency", 'var entries = [2, 4]; export { read } from "./leaf.mjs";'],
])("keeps the existing storage refusal for %s", async (_, source) => {
  const result = await compileMulti(
    { "entry.mjs": source, "leaf.mjs": "export function read() { return 4; }" },
    "entry.mjs",
    options("entry.mjs"),
  );
  expect(requiredPreparedEmission(result)).toBeUndefined();
  expect(result.errors.map(({ message }) => message).join("\n")).toContain(
    "module binding entries has no exact typed storage",
  );
});
