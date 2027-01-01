// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11034: a TypeScript file that compiles to CommonJS imports any member of a CommonJS module by name. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { wrapCompiledExports } from "../src/runtime.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Node's lexer finds none of the members of this function. */
const LIBRARY = `function library() { return "called"; }
library.list = [1, 2];
library.twice = (x) => x * 2;
Object.setPrototypeOf(library, { inherited: "from above" });
module.exports = library;`;

async function compiled(files: Record<string, string>, entry: string) {
  const root = mkdtempSync(join(tmpdir(), "js2-11034-"));
  roots.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  const options = { allowJs: true, target: "standalone", privateFs: {}, skipSemanticDiagnostics: true } as const;
  const result = await compileProject(join(root, entry), options);
  const errors = result.errors.filter(({ severity }) => severity === "error").map(({ message }) => message);
  if (errors.length > 0) return { errors };
  const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
  return { errors, api: wrapCompiledExports(result, instance) as Record<string, () => unknown> };
}

describe("#11034 named imports of a TypeScript file that compiles to CommonJS", () => {
  it("read the members of module.exports", { timeout: 120_000 }, async () => {
    const { errors, api } = await compiled(
      {
        "library.js": LIBRARY,
        "first.ts": `import { list } from "./library.js";\nexport const size = list.length;`,
        "again.ts": `export { twice as double } from "./library.js";`,
        "paths.ts": `export const __dirname = "its own";`,
        "imports-dirname.ts": `import { __dirname } from "./paths.js"; export const folder = () => __dirname;`,
        "main.ts": `import library, { twice, inherited, missing, type Shape } from "./library.js";
          import { size } from "./first.js";
          import { double } from "./again.js";
          export { folder } from "./imports-dirname.js";
          export const result = () => [library(), size, twice(4), double(5), inherited, typeof missing].join();
          export const place = () => __filename.slice(__dirname.length);`,
      },
      "main.ts",
    );
    expect(errors).toEqual([]);
    expect(api!.result!()).toBe("called,2,8,10,from above,undefined");
    expect(api!.place!()).toBe("main.ts");
    expect(api!.folder!()).toBe("its own");
  });

  it.each([
    ["a .mts file", "main.mts", {}],
    ["a file of an ES module package", "main.ts", { "package.json": `{ "type": "module" }` }],
  ])("stay errors in %s, as in Node", { timeout: 120_000 }, async (_, entry, files) => {
    const source = `import { list } from "./library.cjs";\nexport const result = () => list.length;`;
    const { errors } = await compiled({ ...files, "library.cjs": LIBRARY, [entry]: source }, entry);
    expect(errors.join()).toContain("list");
  });
});
