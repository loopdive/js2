// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import typescript from "typescript";
import { expect, it } from "vitest";
import { programTypeChecker } from "../src/checker/program-type-checker.js";
import { computedKeys, memberKey, namesBesideGlobalObject } from "../src/ir/realm/global-names-by-key.js";
import { ts } from "../src/ts-api.js";
import { createProgram } from "../src/type-checker.js";

function script(text: string) {
  const options = { allowJs: true, noLib: true, types: [] };
  const host = typescript.createCompilerHost(options);
  const file = ts.createSourceFile("script.js", text, ts.ScriptTarget.Latest, true);
  host.getSourceFile = (name) => (name === file.fileName ? file : undefined);
  const checker = programTypeChecker(createProgram([file.fileName], options, host));
  return { checker, files: [file] };
}

it("#9970 checks each computed key once and adds names at the first global receiver", () => {
  const { checker, files } = script(`
    Array; "Date";
    ${"table[key];".repeat(128)}
    globalThis.Map;
    var root = globalThis;
    ${"root[key];".repeat(128)}
    globalThis.Set;
  `);
  const computed = computedKeys(files);
  const eligible = new Set(["Array", "Date", "Map", "Set"]);
  let checks = 0;
  const counted = {
    has(name: string) {
      if (name === "Array") checks++;
      return eligible.has(name);
    },
  };
  const result = namesBesideGlobalObject(checker, files, counted, computed, memberKey);
  expect([...result]).toEqual(["Map", "Array", "Date", "Set"]);
  expect(checks).toBe(1);

  // The same list can be used again for a different question.
  expect([...namesBesideGlobalObject(checker, files, new Set(["Date"]), computed)]).toEqual(["Date"]);
});

it("#9970 excludes computed keys whose receivers never carry the global object", () => {
  const { checker, files } = script('globalThis.Map; table[key]; "Date"; table[key];');
  const result = namesBesideGlobalObject(checker, files, new Set(["Map", "Date"]), computedKeys(files), memberKey);
  expect([...result]).toEqual(["Map"]);
});
