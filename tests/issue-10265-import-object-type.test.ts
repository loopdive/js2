// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10265: TypeScript takes the result of `buildCompiledImports` as the import object of `WebAssembly.instantiate`. */
import ts from "typescript";
import { expect, it } from "vitest";
import { buildImports } from "../src/runtime.js";

const EMBEDDER = "tests/embedder.ts";
const TEXT = `
import { buildCompiledImports } from "../src/runtime.js";
export async function run(result: Parameters<typeof buildCompiledImports>[0]) {
  const imports = buildCompiledImports(result);
  const { instance } = await WebAssembly.instantiate(new Uint8Array(result.binary), imports);
  imports.setInstance(instance);
  const service: Function | undefined = imports.env.service;
  return service;
}`;

it("an embedder's TypeScript needs no cast", () => {
  const { config } = ts.readConfigFile("tsconfig.json", ts.sys.readFile);
  const { options } = ts.convertCompilerOptionsFromJson(config.compilerOptions, ".");
  const settings = { ...options, rootDir: undefined, noEmit: true, types: ["node"] };
  const host = ts.createCompilerHost(settings);
  const { getSourceFile, fileExists } = host;
  host.fileExists = (name) => name === EMBEDDER || fileExists(name);
  host.getSourceFile = (name, languageVersion, ...rest) =>
    name === EMBEDDER
      ? ts.createSourceFile(name, TEXT, languageVersion, true)
      : getSourceFile(name, languageVersion, ...rest);
  const program = ts.createProgram([EMBEDDER], settings, host);
  const errors = program
    .getSemanticDiagnostics(program.getSourceFile(EMBEDDER))
    .map(({ messageText }) => ts.flattenDiagnosticMessageText(messageText, "\n"));
  expect(errors).toEqual([]);
});

it("the import object holds the environment and the two functions for the instance", () => {
  expect(Object.keys(buildImports([])).sort()).toEqual(["env", "setExports", "setInstance"]);
});
