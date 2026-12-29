// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { compileProject } from "../src/index.js";
import { javaScriptProgram } from "../src/ir-option/javascript-program.js";
import { systemFile } from "../src/ir-option/system-library.js";
import { joinSystem, providedModule, systemUse } from "../src/ir-option/system-program.js";
import { joinNodeModules, type ProgramFiles } from "../src/node-library/module-files.js";
import { moduleFile } from "../src/shared/contracts/node-library-files.js";
import { runWasiModule } from "./helpers/wasi-command.js";

const entry = "./main.js";
function linked({ files, resolutions }: ProgramFiles) {
  const ast = analyzeMultiSource(
    files,
    entry,
    undefined,
    { allowJs: true, skipSemanticDiagnostics: true },
    resolutions,
  );
  const use = systemUse(ast);
  expect(use?.missing ?? []).toEqual([]);
  const plain = javaScriptProgram(files, entry, ast, new Map(), { resolutions });
  return use ? joinSystem(plain, use) : plain;
}

it("keeps the Node loader and named imports of the full library", () => {
  const files = {
    [entry]: `import { __cjs_load as load } from "fs";
      import { readdirSync } from "node:fs";
      import { on } from "process";
      export function run() { on("exit", () => {}); return load().readdirSync === readdirSync; }`,
  };
  const program = linked(joinNodeModules({ files }, { provided: providedModule }));
  const imports = program.resolutions![entry]!;
  expect(imports.fs).toBe(moduleFile("fs"));
  expect(imports["node|fs"]).toBe(imports.fs);
  expect(imports.process).toBe(moduleFile("process"));
  expect(program.files[imports.fs!]).toContain("export const __cjs_load");
  expect(program.files[systemFile("fs")]).toBeUndefined();
});

it("resolves the same bare name independently for two importers", () => {
  const files = {
    [entry]: 'import "./other.js"; import { own } from "fs"; console.log(own);',
    "./own.js": "export const own = 1;",
    "./other.js": 'import { readSync } from "fs"; console.log(readSync);',
  };
  const program = linked({ files, resolutions: { [entry]: { fs: "./own.js" } } });
  expect(program.resolutions![entry]!.fs).toBe("./own.js");
  expect(program.resolutions!["./other.js"]!.fs).toBe(systemFile("fs"));
  expect(program.files[systemFile("fs")]).not.toContain("__cjs_load");
});

it("shares the small module across both spellings and keeps just the requested members", () => {
  const files = {
    [entry]: `import { __cjs_load as load } from "fs";
      import { writeSync } from "node:fs";
      export const same = load().writeSync === writeSync;`,
  };
  const program = linked(joinNodeModules({ files }, { provided: providedModule }));
  const imports = program.resolutions![entry]!;
  expect(imports.fs).toBe(systemFile("fs"));
  expect(imports["node|fs"]).toBe(imports.fs);
  const facade = program.files[systemFile("fs")];
  expect(facade).toContain("__cjs_load");
  expect(facade).toContain("writeSync");
  expect(facade).not.toContain("readFileSync");
});

it("runs nested requires on the small WASI modules", async () => {
  const dir = mkdtempSync(join(tmpdir(), "js2-system-loaders-"));
  try {
    const file = join(dir, "command.cjs");
    writeFileSync(
      file,
      `function print() {
      const { writeSync } = require("fs");
      writeSync(1, require("node:process").cwd() + "\\n");
    }
    print();`,
    );
    const result = await compileProject(file, { target: "wasi", ir: true, skipSemanticDiagnostics: true });
    expect(result.errors.filter((e) => e.severity === "error")).toEqual([]);
    expect(await runWasiModule(result.binary)).toEqual({ out: "/\n", err: "", status: 0 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}, 120_000);
