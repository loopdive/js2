// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10820: the packages of this repository. A package is a folder with a manifest and a link in
// `packages/node_modules/`; these are the tools that read the two, each on a scratch root.
import { execFileSync } from "node:child_process";
import { lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { declarationPlaces } from "../scripts/build/declaration-places.mjs";
import { packageImportFaults } from "../scripts/check-package-imports.mjs";
import { sourceFolders, workspacePackages } from "../scripts/lib/workspace-packages.mjs";
import { moveToPackages } from "../scripts/move-to-package.mjs";
import { scratchPackages } from "./helpers/scratch-packages.js";

let root: string;
let scratch: ReturnType<typeof scratchPackages>;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "js2-packages-"));
  scratch = scratchPackages(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const read = (path: string): string => readFileSync(join(root, path), "utf8");

/** What is still in `src/` and one package below `packages/`, each using the other as the manifests allow. */
function coreAndLeaf(): void {
  scratch.packageAt("src", {
    name: "@scratch/core",
    exports: { "./shared/*.js": "./shared/*.ts" },
    dependencies: ["@scratch/leaf"],
  });
  scratch.packageAt("packages/leaf", {
    name: "@scratch/leaf",
    exports: { "./leaf.js": "./src/leaf.ts" },
    dependencies: ["@scratch/core"],
  });
  scratch.file("src/shared/one.ts", "export const one = 1;\n");
  scratch.file("src/hidden.ts", "export const hidden = 0;\n");
  scratch.file("src/driver.ts", 'import { leaf } from "../packages/leaf/src/leaf.js";\nexport const driven = leaf;\n');
  scratch.file(
    "packages/leaf/src/leaf.ts",
    'import { one } from "@scratch/core/shared/one.js";\nexport const leaf = one;\n',
  );
  scratch.file("packages/leaf/src/inner.ts", 'export { leaf } from "./leaf.js";\n');
}

describe("#10820 the packages of a root", () => {
  it("reads each package from its link and its manifest", () => {
    coreAndLeaf();
    expect(workspacePackages(root)).toEqual([
      {
        name: "@scratch/core",
        folder: "src",
        modules: "src",
        exports: ["./shared/*.js"],
        dependencies: ["@scratch/leaf"],
      },
      {
        name: "@scratch/leaf",
        folder: "packages/leaf",
        modules: "packages/leaf/src",
        exports: ["./leaf.js"],
        dependencies: ["@scratch/core"],
      },
    ]);
    expect(sourceFolders(root)).toEqual(["src", "packages/leaf/src"]);
  });

  it("knows no package in a root without the links, and src/ is still a source folder there", () => {
    scratch.manifest("packages/leaf", { name: "@scratch/leaf", exports: { "./*.js": "./src/*.ts" } });
    expect(workspacePackages(root)).toEqual([]);
    expect(sourceFolders(root)).toEqual(["src"]);
  });

  it.each([
    ["a link whose name is not the manifest's", "@scratch/other", { "./*.js": "./src/*.ts" }, /leads to the package/],
    ["modules outside a src/ folder", "@scratch/leaf", { "./*.js": "./lib/*.ts" }, /not in a src\/ folder/],
    [
      "modules in two folders",
      "@scratch/leaf",
      { "./a.js": "./src/a.ts", "./b.js": "./src/deep/b.ts" },
      /more than one/,
    ],
    ["an export under another name", "@scratch/leaf", { "./a.js": "./src/b.ts" }, /does not name/],
  ])("refuses %s", (_what, name, exports, message) => {
    scratch.packageAt("packages/leaf", { name: "@scratch/leaf", exports: {} });
    scratch.manifest("packages/leaf", { name, exports });
    expect(() => workspacePackages(root)).toThrow(message);
  });
});

describe("#10820 check:package-imports", () => {
  beforeEach(coreAndLeaf);

  it("passes imports that the manifests allow: a name below packages/, a path from src/", () => {
    expect(packageImportFaults(root)).toEqual([]);
  });

  it("reports a package that the importer's manifest does not list", () => {
    scratch.packageAt("packages/other", { name: "@scratch/other", exports: { "./*.js": "./src/*.ts" } });
    scratch.file("packages/other/src/other.ts", '\nimport type { leaf } from "@scratch/leaf/leaf.js";\n');
    expect(packageImportFaults(root)).toEqual([
      "packages/other/src/other.ts:2: imports @scratch/leaf, which packages/other/package.json does not list",
    ]);
  });

  it("reports a module that its package does not export, by name and by path", () => {
    scratch.file("packages/leaf/src/leaf.ts", 'export * from "@scratch/core/hidden.js";\n');
    scratch.file("src/driver.ts", 'export const inner = () => import("../packages/leaf/src/inner.js");\n');
    expect(packageImportFaults(root)).toEqual([
      "packages/leaf/src/leaf.ts:1: imports @scratch/core/hidden.js, which @scratch/core does not export",
      "src/driver.ts:1: imports ../packages/leaf/src/inner.js, which @scratch/leaf does not export",
    ]);
  });

  it("reports a path below packages/ that reaches into another package or leaves every package", () => {
    scratch.file(
      "packages/leaf/src/leaf.ts",
      'import { one } from "../../../src/shared/one.js";\nimport { tool } from "../../../scripts/tool.js";\n',
    );
    scratch.file("src/driver.ts", 'import { tool } from "../scripts/tool.js";\n');
    expect(packageImportFaults(root)).toEqual([
      "packages/leaf/src/leaf.ts:1: reaches into @scratch/core by a path: name the package",
      "packages/leaf/src/leaf.ts:2: leaves its package for scripts/tool.js, which is in no package",
    ]);
  });
});

describe("#10820 the places of the published declarations", () => {
  beforeEach(coreAndLeaf);

  it("puts each source folder's declarations one level above its src/", () => {
    const { placeOf } = declarationPlaces(root);
    expect(placeOf("src/shared/one.d.ts")).toBe("shared/one.d.ts");
    expect(placeOf("packages/leaf/src/leaf.d.ts")).toBe("packages/leaf/leaf.d.ts");
    expect(placeOf("scripts/tool.d.ts")).toBeUndefined();
  });

  it("names a module of the source folders by the path between the two places", () => {
    const { textOf } = declarationPlaces(root);
    expect(
      textOf(
        "src/deep/driver.d.ts",
        'import { leaf } from "../../packages/leaf/src/leaf.js";\nimport ts from "typescript";\n' +
          'export declare const one: typeof import("../shared/one.js").one;\n',
      ),
    ).toBe(
      'import { leaf } from "../packages/leaf/leaf.js";\nimport ts from "typescript";\n' +
        'export declare const one: typeof import("../shared/one.js").one;\n',
    );
    expect(textOf("packages/leaf/src/leaf.d.ts", 'export { one } from "@scratch/core/shared/one.js";\n')).toBe(
      'export { one } from "../../shared/one.js";\n',
    );
  });
});

describe("#10820 moving a folder of src/ into a package", () => {
  const TABLE = { "src/front/x": "packages/x" };
  const git = (...args: string[]): string =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    });

  beforeEach(() => {
    scratch.packageAt("src", { name: "@scratch/core", exports: { "./core.js": "./core.ts" } });
    scratch.manifest("packages/x", {
      name: "@scratch/x",
      exports: { "./a.js": "./src/a.ts" },
      dependencies: ["@scratch/core"],
    });
    scratch.file("src/core.ts", "export const core = 1;\n");
    scratch.file("src/front/x/README.md", "# x\n");
    scratch.file("src/front/x/b.ts", "export const b = 1;\n");
    scratch.file(
      "src/front/x/a.ts",
      'import { b } from "./b.js";\nimport { core } from "../../core.js";\nexport const a = b + core;\n',
    );
    scratch.file("src/driver.ts", 'import { a } from "./front/x/a.js";\nimport { b } from "./front/x/b.js";\n');
    scratch.file(
      "tests/x.test.ts",
      'import { a } from "../src/front/x/a.js";\nvi.mock("../src/front/x/b.js");\n' +
        'const raw = () => import("../src/front/x/a.js?raw");\n',
    );
    scratch.file("notes.md", "The front end is in src/front/x/.\n");
    git("init", "--quiet");
    git("add", "--all");
  });

  it("moves the files, names the package, and rewrites every import that crosses the boundary", () => {
    expect(moveToPackages(root, TABLE)).toEqual({
      moved: 3,
      rewritten: 3,
      unexported: ["@scratch/x: ./b.js"],
      mentions: ["notes.md"],
    });
    expect(lstatSync(join(root, "packages/node_modules/@scratch/x")).isSymbolicLink()).toBe(true);
    expect(git("ls-files", "packages").trim().split("\n")).toEqual([
      "packages/node_modules/@scratch/core",
      "packages/node_modules/@scratch/x",
      "packages/x/README.md",
      "packages/x/package.json",
      "packages/x/src/a.ts",
      "packages/x/src/b.ts",
    ]);
    // Inside the package a path, into another package its name, and a path again from where no name resolves.
    expect(read("packages/x/src/a.ts")).toBe(
      'import { b } from "./b.js";\nimport { core } from "@scratch/core/core.js";\nexport const a = b + core;\n',
    );
    expect(read("src/driver.ts")).toBe(
      'import { a } from "../packages/x/src/a.js";\nimport { b } from "../packages/x/src/b.js";\n',
    );
    expect(read("tests/x.test.ts")).toBe(
      'import { a } from "../packages/x/src/a.js";\nvi.mock("../packages/x/src/b.js");\n' +
        'const raw = () => import("../packages/x/src/a.js?raw");\n',
    );
    // What the manifests still lack is what the check reports.
    expect(packageImportFaults(root)).toEqual([
      "src/driver.ts:1: imports @scratch/x, which src/package.json does not list",
      "src/driver.ts:2: imports @scratch/x, which src/package.json does not list",
    ]);
  });

  it("moves what a branch added to the old folder when it runs again", () => {
    moveToPackages(root, TABLE);
    scratch.file("src/front/x/c.ts", 'import { a } from "./a.js";\nimport { core } from "../../core.js";\n');
    scratch.file("src/late.ts", 'import { a } from "./front/x/a.js";\n');
    git("add", "--all");
    expect(moveToPackages(root, TABLE)).toMatchObject({ moved: 1, rewritten: 2 });
    expect(read("packages/x/src/c.ts")).toBe(
      'import { a } from "./a.js";\nimport { core } from "@scratch/core/core.js";\n',
    );
    expect(read("src/late.ts")).toBe('import { a } from "../packages/x/src/a.js";\n');
  });

  it("repairs what git merged into the moved files with the paths of the old folder", () => {
    const table = { "src/made/x-*": "packages/x", ...TABLE };
    scratch.file("src/made/x-one.ts", "export const one = 1;\n");
    git("add", "--all");
    moveToPackages(root, table);
    scratch.file("src/made/x-two.ts", "export const two = 2;\n");
    scratch.file(
      "packages/x/src/b.ts",
      'import { core } from "../../core.js";\nimport { one } from "../../made/x-one.js";\n' +
        'import { two } from "../../made/x-two.js";\nimport { a } from "./a.js";\n',
    );
    git("add", "--all");
    expect(moveToPackages(root, table)).toMatchObject({ moved: 1, rewritten: 1 });
    expect(read("packages/x/src/b.ts")).toBe(
      'import { core } from "@scratch/core/core.js";\nimport { one } from "./made/x-one.js";\n' +
        'import { two } from "./made/x-two.js";\nimport { a } from "./a.js";\n',
    );
  });

  it("changes nothing when a move cannot be carried out", () => {
    const driver = read("src/driver.ts");
    scratch.file("packages/x/src/b.ts", "export const b = 2;\n");
    git("add", "--all");
    expect(() => moveToPackages(root, TABLE)).toThrow("already in the package: packages/x/src/b.ts");
    expect(() => moveToPackages(root, { "src/dri*": "packages/x" })).toThrow("src/dri* names no folder below src/");
    expect(read("src/driver.ts")).toBe(driver);
  });

  it("finds a module that an earlier move took into another package", () => {
    scratch.manifest("packages/y", { name: "@scratch/y", exports: { "./p.js": "./src/p.ts" } });
    scratch.file("src/front/y/p.ts", "export const p = 1;\n");
    git("add", "--all");
    const table = { "src/front/y": "packages/y", ...TABLE };
    moveToPackages(root, table);
    scratch.file("packages/x/src/b.ts", 'import { p } from "../y/p.js";\n');
    expect(moveToPackages(root, table)).toMatchObject({ moved: 0, rewritten: 1 });
    expect(read("packages/x/src/b.ts")).toBe('import { p } from "@scratch/y/p.js";\n');
  });

  it("moves the files that a start of their names chooses, with their folder", () => {
    scratch.file("src/made/x-one.ts", 'export { core } from "../core.js";\n');
    scratch.file("src/made/other.ts", 'export { core } from "./x-one.js";\n');
    git("add", "--all");
    expect(moveToPackages(root, { "src/made/x-*": "packages/x" })).toMatchObject({ moved: 1, rewritten: 2 });
    expect(read("packages/x/src/made/x-one.ts")).toBe('export { core } from "@scratch/core/core.js";\n');
    expect(read("src/made/other.ts")).toBe('export { core } from "../../packages/x/src/made/x-one.js";\n');
  });
});
