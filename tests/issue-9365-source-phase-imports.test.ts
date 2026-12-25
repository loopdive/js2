// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9365) `import source x from "m"` on the strict Prepared entry. No JavaScript module has a source, and Node 25 knows
// none of this for one, so the expected results are written out.
import { describe, expect, it } from "vitest";
import { withoutSourceImports } from "../src/test262/source-phase-imports.js";
import { ts } from "../src/ts-api.js";
import { modulesPrint, modulesRefusal, scriptPrints } from "./helpers/prepared-module-agreement.js";
import { harnessSourceParts } from "./test262-original-harness.js";

const rewritten = (text: string): string | undefined => {
  const source = ts.createSourceFile("a.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return withoutSourceImports([source]).get("a.js");
};

describe("#9365 import source", () => {
  it.each([
    [`import source x from "m";`, `import { "the source of a JavaScript module" as x } from "m";`],
    [`import\n  source\n  from from "m"`, `import\n  { "the source of a JavaScript module" as\n  from } from "m"`],
  ])("is recognized: %j", (text, expected) => {
    expect(rewritten(text)).toBe(expected);
  });

  it.each([
    `import source from "m";`,
    `import from from "m";`,
    `import source, { x } from "m";`,
    `import source x, { y } from "m";`,
    `import s\\u006furce x from "m";`,
    `const text = 'import source x from "m"';`,
  ])("is another text: %j", (text) => {
    expect(rewritten(text)).toBeUndefined();
  });

  it("keeps a program from linking", async () => {
    const files = { "m.mjs": `export {};`, "entry.mjs": `import source x from "./m.mjs"; x;` };
    expect(await modulesRefusal(files)).toContain("import of x resolves to no");
  });

  it("stays the default import named source without a second name", async () => {
    await modulesPrint(
      { "m.mjs": `export default 1;`, "entry.mjs": `import source from "./m.mjs"; console.log(String(source));` },
      ["1"],
    );
  });

  it("rejects an import() with the error of the load before that of the link", async () => {
    const entry = `
      const failed = (error) => console.log(String(error.name));
      import("./source.mjs").catch(failed).then(() => import("./absent.mjs")).catch(failed);
    `;
    const modules = {
      "m.mjs": `export {};`,
      "source.mjs": `import source x from "./m.mjs";`,
      "absent.mjs": `import "./source.mjs"; import source x from "./none.mjs";`,
    };
    await scriptPrints(entry, modules, "SyntaxError\nTypeError\n");
  });
});

it("#9365 the host's $262 has AbstractModuleSource for the tests that ask for it", () => {
  const parts = (body: string) => harnessSourceParts({ includes: [], flags: [] }, false, body).map(({ name }) => name);
  expect(parts(`$262.AbstractModuleSource;`)).toContain("__js2wasm_test262_module_source__.js");
  expect(parts(`$262.global;`)).not.toContain("__js2wasm_test262_module_source__.js");
});
