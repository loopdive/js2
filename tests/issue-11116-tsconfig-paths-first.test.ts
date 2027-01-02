// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#11116) `paths` of a project's tsconfig.json come before the `exports` of a package, also where that is the project. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { compileProject } from "../src/index.js";
import { ModuleResolver } from "../src/resolve.js";
import { stdoutOf } from "./helpers/prepared-stdout.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-11116-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const exports = { "./*": "./dist/*.js" };
const paths = {
  "lib/*": ["./src/*"],
  "dep/*": ["./missing/*", "./other/*"],
  "typed/*": ["./types/*"],
  "#own/*": ["./src/*"],
};
const FILES: Record<string, string> = {
  "package.json": JSON.stringify({ name: "lib", type: "module", exports, imports: { "#own/*": "./dist/*.js" } }),
  "tsconfig.json": JSON.stringify({ compilerOptions: { paths } }),
  "main.ts": `import { same } from "lib/tools"; import { tool } from "lib/tools/tool"; console.log(same(tool));`,
  "src/tools/index.ts": `import { tool } from "./tool"; export const same = (other: unknown) => other === tool;`,
  "src/tools/tool.ts": "export function tool() {}",
  "dist/tools/tool.js": "export function tool() {}",
  "other/a.ts": "export const a = 1;",
  "types/a.d.ts": "export const a: number;",
  ...Object.fromEntries(
    ["dep", "typed"].flatMap((name) => [
      [`node_modules/${name}/package.json`, JSON.stringify({ name, type: "module", exports })],
      ...["a", "b"].map((file) => [
        `node_modules/${name}/dist/${file}.js`,
        `import "dep/a"; export const ${file} = 2;`,
      ]),
    ]),
  ),
};
for (const [name, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
}

it("starts inherited paths at the folder that states them", () => {
  const folder = join(root, "packages/app");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "tsconfig.json"), `{ "extends": "../../tsconfig.json" }`);
  const found = new ModuleResolver(folder, { allowJs: true }).resolve("dep/a", join(folder, "main.ts"), "esm-import");
  expect(relative(root, found!)).toBe("other/a.ts");
});

describe("resolves", () => {
  const resolver = new ModuleResolver(root, { allowJs: true });
  const INSTALLED = "node_modules/dep/dist/b.js";
  it.each([
    ["the project's own name", "lib/tools/tool", "main.ts", "src/tools/tool.ts"],
    ["the second place, where the first has no file", "dep/a", "main.ts", "other/a.ts"],
    ["the package, where no place has a file", "dep/b", "main.ts", INSTALLED],
    ["the package, where the place has only types", "typed/a", "main.ts", "node_modules/typed/dist/a.js"],
    ["the package, for a file of a dependency", "dep/a", INSTALLED, "node_modules/dep/dist/a.js"],
    ["a name that package.json has in `imports`", "#own/tools/tool", "main.ts", "src/tools/tool.ts"],
  ])("%s", (_, specifier, importer, expected) => {
    const from = join(root, importer);
    expect(relative(root, resolver.resolve(specifier, from, "esm-import")!)).toBe(expected);
    expect(relative(root, resolver.resolveRequireInModule(specifier, from)!)).toBe(expected);
  });
});

it("has one copy of a file that is imported by its name and by its path", async () => {
  const { success, errors, binary } = await compileProject(join(root, "main.ts"), { target: "standalone" });
  expect(success, JSON.stringify(errors)).toBe(true);
  const { instance } = await WebAssembly.instantiate(binary as BufferSource, {});
  expect(stdoutOf(instance.exports)).toBe("true\n");
});
