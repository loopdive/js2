// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#11121) `import()` of a module of Node, which answers the same namespace as its `import * as`. */
import { describe, expect, it } from "vitest";
import { threadedSource, withThreadlessModule } from "../src/compiler/worker-programs.js";
import { compileMulti } from "../src/index.js";
import { joinNodeModules } from "../src/node-library/module-files.js";
import { mayImportNodeModule } from "../src/node-library/shipped-modules.js";
import { moduleFile, SCRIPTS_VM } from "../src/shared/contracts/node-library-files.js";
import { printedBy } from "./helpers/prepared-stdout.js";

const MAIN = `
import * as imported from "node:path";
const load = async () => {
  const path = await import("node:path");
  const none = await import("./" + "none.js").catch((error) => error.name);
  const { isMainThread, default: threads } = await import("node:worker_threads");
  console.log(path.join("a", "b"), path.default.join === path.join, path === imported, none, isMainThread, threads.threadId);
  console.log(path === await import("path"), path === await import(\`node:path\`), "basename" in path);
};
load();`;

it("answers the module's namespace", { timeout: 300_000 }, async () => {
  const { success, errors, binary } = await compileMulti({ "main.js": MAIN }, "main.js", {
    target: "standalone",
    platform: "node",
    prefer: "quick-build",
  });
  expect(success, JSON.stringify(errors)).toBe(true);
  expect(printedBy(binary)).toBe("a/b true true TypeError true 0\ntrue true true\n");
});

it("leaves an import() of anything else alone", () => {
  const files = { "main.js": `const worker_threads = import("./worker_threads.js");` };
  expect(withThreadlessModule(files)).toEqual(files);
});

it("finds an import() wherever it stands", () => {
  const main = 'const p = import("node:path");\nimport os from "node:os";\nimport(`node:util`);';
  const { files } = joinNodeModules({ files: { "main.js": main } }, { isForNode: true });
  expect(files["main.js"]).toBe(main.replaceAll("node:", "node|"));
  expect(mayImportNodeModule({ "main.js": "import(`node:util`)" })).toBe(true);
});

it("keeps the realms of scripts beside an import() of vm", () => {
  const lacks: string[] = [];
  const main = `import vm from "node:vm"; vm.runInNewContext("1 + 1"); import("node:vm").catch(() => {});`;
  const { files } = joinNodeModules(
    { files: { "main.js": main } },
    { isForNode: true, unsupported: (what) => lacks.push(what) },
  );
  expect(lacks).toEqual([]);
  expect(Object.keys(files)).toEqual(expect.arrayContaining([moduleFile(SCRIPTS_VM), moduleFile("vm")]));
});

describe("import() of node:worker_threads", () => {
  const WORKER = "const { Worker } = await import('node:worker_threads');";

  it.each([
    ["after a line without a semicolon", "const a = 1\nimport('node:worker_threads').then(String)"],
    ["beside another require", "const require = String; import('node:worker_threads');"],
    ["below a parameter require", "function f(require) { return import('node:worker_threads'); }"],
  ])("is a promise of the module %s", (_, main) => {
    const text = withThreadlessModule({ "main.js": main })["main.js"]!;
    expect(text).toBe(main.replace(/import\(.*?\)/, /globalThis\.Promise\.resolve\(.*?\)/.exec(text)![0]));
  });

  it("leaves a require alone that is another function", () => {
    const main = "const require = String; require('node:worker_threads');";
    expect(withThreadlessModule({ "main.js": main })["main.js"]).toBe(main);
  });

  it("shows which programs a Worker runs", () => {
    const main = `${WORKER} if (globalThis.x) new Worker("1 + 1", { eval: true });`;
    expect(threadedSource({ "main.mjs": main })!.texts).toEqual(["1 + 1"]);
  });
});
