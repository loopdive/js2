// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9199) A program that cannot be linked is refused with a SyntaxError of the resolution phase, located and named. */
import { describe, expect, it } from "vitest";
import {
  compileMulti,
  requiredPreparedFrontendFailure,
  type Test262CompileOptions,
} from "../src/test262/test262-prepared-entry.js";
import { typedModuleName, typedModuleSource } from "../src/shared/contracts/typed-module.js";

const OPTIONS: Test262CompileOptions = {
  wholeProgram: { kind: "prepared-program-required", version: 1 },
  target: "standalone",
  allowJs: true,
  strictJsSyntax: true,
  enforceJsEarlyErrors: true,
  skipSemanticDiagnostics: true,
  inferModuleStrictArguments: true,
  scriptGoal: false,
  moduleGoal: true,
};

const json = (file: string, text: string) => ({
  [typedModuleName(file, "json")]: typedModuleSource(file, text, "json"),
});

const compiled = (entry: string, files: Record<string, string>, options: Partial<Test262CompileOptions> = {}) =>
  compileMulti({ ...files, "./entry.js": entry }, "./entry.js", { ...OPTIONS, ...options });

/** Phase, place and text of the refusal; undefined: the frontend did not reject the program. */
async function rejection(entry: string, files: Record<string, string>, options?: Partial<Test262CompileOptions>) {
  const result = await compiled(entry, files, options);
  const failure = requiredPreparedFrontendFailure(result);
  if (!failure) return undefined;
  expect(result.success).toBe(false);
  const [{ file, line, message }] = failure.diagnostics as [(typeof failure.diagnostics)[0]];
  return `${failure.phase} ${file}:${line} ${message}`;
}

describe("#9199 link errors", () => {
  it("a Script with an import is a syntax error, whatever the import names (#9489)", async () => {
    const script = { scriptGoal: true, moduleGoal: false, inferModuleStrictArguments: false };
    expect(await rejection(`import v from "./entry.js";`, {}, script)).toBe(
      "early entry.js:1 'import' declarations are only allowed in a module",
    );
  });

  it("names a binding no module provides, or two do", async () => {
    const one = { "./a.js": "export var x = 1;" };
    expect(await rejection(`import { y } from "./a.js";`, one)).toBe(
      "resolution entry.js:1 import of y resolves to no binding (missing)",
    );
    expect(await rejection(`\nexport { y as z } from "./a.js";`, one)).toMatch(
      /^resolution entry\.js:2 export of z .*missing/,
    );
    expect(await rejection(`import "./b.js";`, { ...one, "./b.js": `import y from "./a.js";` })).toMatch(
      /^resolution b\.js:1 import of y/,
    );
    const two = { ...one, "./b.js": "export var x = 2;", "./c.js": `export * from "./a.js"; export * from "./b.js";` };
    expect(await rejection(`import { x } from "./c.js";`, two)).toMatch(/\(ambiguous\)$/);
    expect(await rejection(`export { x } from "./a.js";`, { "./a.js": `export { x } from "./entry.js";` })).toMatch(
      /^resolution /,
    );
  });

  it("names a requested module that has a syntax error, and leaves the entry's own to the parser", async () => {
    expect(await rejection(`import {} from "./a.js";`, { "./a.js": "0++;" })).toBe(
      `resolution entry.js:1 "./a.js" has a syntax error`,
    );
    expect(await rejection(`import {} from "./a.js"; 0++;`, { "./a.js": "0++;" })).toMatch(/^early /);
  });

  it("rejects a file that holds no JSON, and a name of one that does", async () => {
    const entry = (clause: string) => `import ${clause} from "./a.json" with { type: "json" };`;
    expect(await rejection(entry("a"), json("./a.json", "{ a: 0 }"))).toMatch(/^resolution /);
    expect(await rejection(entry("{ a }"), json("./a.json", `{ "a": 0 }`))).toMatch(/^resolution .*import of a /);
  });

  it("reads import attributes after a line break, and links what resolves", async () => {
    const files = json("./a.json", "42");
    for (const entry of [
      `import a from "./a.json"\nwith\n{ type: "json" };\nexport function f() { return a; }`,
      `import a from "./a.json" // why\n  with { type: "json" }\nexport function f() { return a; }`,
    ]) {
      const result = await compiled(entry, files);
      expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
      expect(requiredPreparedFrontendFailure(result)).toBeUndefined();
    }
    const missing = `import "./a.js"\nwith {};\nimport { y } from "./a.js";`;
    expect(await rejection(missing, { "./a.js": "export var x;" })).toMatch(/^resolution entry\.js:3 /);
  });
});
