// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#11108) A module of Node that only a file imports of which the program takes types is not in the program. */
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { compileMulti } from "../src/index.js";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { moduleRequests, moduleRequestsBySyntax } from "../src/shared/module-requests.js";
import { ts } from "../src/ts-api.js";
import { stdoutOf } from "./helpers/prepared-stdout.js";

const LIBRARY = "<node-library>.js";
/** Loads Node's library where it runs. */
const SHAPE = `import { inspect } from "node:util"; export class Shape { text = inspect({}); }`;

describe("joinNodeModules", () => {
  const hasLibrary = (main: string, others: Record<string, string> = {}): boolean => {
    const program = { files: { "main.ts": main, "shape.ts": SHAPE, ...others }, entry: "main.ts" };
    return LIBRARY in joinNodeModules(program, { provided: () => undefined, isForNode: true }).files;
  };

  it.each([
    ["import type", `import type { Shape } from "./shape"; let s: Shape | undefined;`],
    ["a name only used as a type", `import { Shape } from "./shape"; let s: Shape | undefined;`],
    ["export type", `export type { Shape } from "./shape"; export { type Shape as Other } from "./shape";`],
    ["a type of import()", `let s: import("./shape").Shape | undefined;`],
  ])("leaves the library out: %s", (_, main) => {
    expect(hasLibrary(main)).toBe(false);
  });

  it.each([
    ["a value", `import { Shape } from "./shape"; new Shape();`],
    ["a value under another name", `import { Shape as Form } from "./shape"; export { Form };`],
    ["a superclass", `import { Shape } from "./shape"; class Square extends Shape {}`],
    ["effects", `import type { Shape } from "./shape"; import "./shape";`],
    ["all exports", `export * from "./shape";`],
    ["import()", `import type { Shape } from "./shape"; import("./shape");`],
    ["a computed import()", `import type { Shape } from "./shape"; const load = (n: string) => import("./" + n);`],
    ["require", `import type { Shape } from "./shape"; const load: any = globalThis; load("./shape");`],
  ])("keeps the library: %s", (_, main) => {
    expect(hasLibrary(main)).toBe(true);
  });

  it("keeps what a file needs that another one loads", () => {
    const main = `import type { Shape } from "./shape"; import "./other"; let s: Shape | undefined;`;
    expect(hasLibrary(main, { "other.ts": "export {};" })).toBe(false);
    expect(hasLibrary(main, { "other.ts": `import { Shape } from "./shape"; new Shape();` })).toBe(true);
  });
});

it("never takes a statement that requests a module for one that only names types", () => {
  const files = {
    "a.ts": "export class A {} export const b = 1; export type T = 1; export interface I {} export default A;",
    "main.tsx": `import A from "./a"; import { A as Used } from "./a"; import { A as Typed } from "./a"; import { T } from "./a";
      import * as all from "./a"; import * as space from "./a"; import type { I } from "./a"; import { type I as J } from "./a";
      import { b } from "./a"; import {} from "./a"; import { A as Base } from "./a"; import { A as Shown } from "./a";
      import { A as Queried } from "./a"; import { b as shorthand } from "./a"; import "./a";
      export { A as again } from "./a"; export { T as U } from "./a"; export * from "./a"; export type { I as K } from "./a";
      import Alias = space.A; new Alias(); new Used(); let t: Typed | T | I | J | space.A; all.b; class C extends Base {} let q: typeof Queried; ({ shorthand });
      function f(b: number) { return b; } export { Shown };`,
  };
  const ast = analyzeMultiSource(files, "main.tsx", undefined, { allowJs: true });
  const [byChecker, bySyntax] = [moduleRequests(ast.checker), moduleRequestsBySyntax()];
  const statements = ast.sourceFiles
    .find(({ fileName }) => fileName.includes("main"))!
    .statements.filter((statement) => ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement));
  const textsWhere = (requests: typeof byChecker) =>
    statements.filter(requests).map((statement) => statement.getText());
  const [known, told] = [textsWhere(byChecker), textsWhere(bySyntax)];
  expect(known.filter((text) => !told.includes(text))).toEqual([]);
  // The two that it cannot tell: a local name hides the import, and the type does not say what it is.
  expect(told.filter((text) => !known.includes(text))).toEqual([
    `import { b } from "./a";`,
    `export { T as U } from "./a";`,
  ]);
});

it.each([
  ["Buffer", 'Buffer.from("a")'],
  ["process", "process.env"],
  ["global", "global"],
  ["globalThis.Buffer", "globalThis.Buffer"],
])("a file of types can read the global %s", async (_, value) => {
  const files = {
    "main.ts": `import type { V } from "./shape"; let v: V | undefined; console.log(v === undefined);`,
    "shape.ts": `export const v = ${value}; export type V = typeof v;`,
  };
  const { success, errors, binary } = await compileMulti(files, "main.ts", { target: "standalone", platform: "node" });
  expect(success, JSON.stringify(errors)).toBe(true);
  expect(binary.length).toBeLessThan(20_000);
});

it("compiles only the part of the library that runs", { timeout: 120_000 }, async () => {
  const main = `import type { Shape } from "./shape"; import { join } from "node:path"; let s: Shape | undefined; console.log(join("a", "b"), s === undefined);`;
  const program = { "main.ts": main, "shape.ts": SHAPE };
  const { success, errors, binary } = await compileMulti(program, "main.ts", {
    target: "standalone",
    platform: "node",
    prefer: "quick-build",
  });
  expect(success, JSON.stringify(errors)).toBe(true);
  expect(Buffer.from(binary).includes("showHidden")).toBe(false);
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
  expect(stdoutOf(instance.exports)).toBe("a/b true\n");
});
