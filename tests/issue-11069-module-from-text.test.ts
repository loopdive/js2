// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11069: a program that loads a CommonJS module from a text of its own, with Node's `Module`. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { exportsOf } from "./helpers/answers-as-node.js";
import { compileProjectApart } from "./helpers/child-compile.js";
import { ModuleResolver } from "../src/index.js";
import { resolveCjsLoaderGraph } from "../src/resolve/cjs-loader-graph.js";

const root = realpathSync(mkdtempSync(join(tmpdir(), "js2-11069-")));
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Node looks for the packages from the place of the text, js2 in what the program contains. */
const PLACE = join(root, "made.js");
const FILES: Record<string, string> = {
  "node_modules/equal/index.js": "module.exports = { name: 'equal' };",
  "node_modules/twice/index.js": "module.exports = 1;",
  "node_modules/broken/index.js": "module.exports = ;",
  "node_modules/esm/package.json": '{ "type": "module", "main": "index.js" }',
  "node_modules/esm/index.js": "globalThis.ranEarly = true; export default 1;",
  "node_modules/other/node_modules/twice/index.js": "module.exports = 2;",
  "node_modules/other/index.js": "exports.code = 'require(\"twice\")';",
  // The file that loads the texts has another `single`, and no text that names it.
  "node_modules/single/index.js": "module.exports = 1;",
  "node_modules/user/node_modules/single/index.js": "module.exports = 2;",
  "node_modules/user/index.js": "exports.code = 'require(\"single\")';",
  "load.js": `
    const Module = require("module");
    const parent = module.parent;
    module.exports = (text, name) => {
      const made = new Module(name, parent);
      const held = parent.children.includes(made);
      made.filename = name;
      made.paths = Module._nodeModulePaths(${JSON.stringify(root)});
      made._compile(text, name);
      parent.children.splice(parent.children.indexOf(made), 1);
      return { made, held: held && !parent.children.includes(made), isModule: made instanceof Module };
    };`,
  "main.mjs":
    'import program from "./program.js"; export const result = () => program.result(); export const refused = () => program.refused();',
  "program.js": `
    const load = require("./load");
    const equal = require("equal");
    equal.code = 'require("equal")';
    const sep = 'require("path").sep';
    const lines = \`
      const os = require("os");
      exports.eol = os.EOL;\`;
    const answer = (run) => { try { return run(); } catch (error) { return error.name; } };
    exports.result = () => {
      const { made, held, isModule } = load(
        '"use strict"; exports.equal = ' + equal.code + "; exports.sep = " + sep +
        "; exports.own = [__filename, __dirname, this === exports, typeof module.exports];",
        ${JSON.stringify(PLACE)},
      );
      return JSON.stringify([
        made.exports, made.exports.equal === equal, made.id, held, isModule,
        answer(() => load("#!/bin/node\\nmodule.exports = 7", ${JSON.stringify(PLACE)}).made.exports),
        load(lines, ${JSON.stringify(PLACE)}).made.exports,
        load("exports.isLoaded = Boolean(module.parent)", ${JSON.stringify(PLACE)}).made.exports,
        answer(() => load("throw new TypeError('x')", ${JSON.stringify(PLACE)})),
        answer(() => load("(", ${JSON.stringify(PLACE)})),
        answer(() => load("require(1)", ${JSON.stringify(PLACE)})),
        answer(() => load("require('not-' + 'there')", ${JSON.stringify(PLACE)})),
      ]);
    };
    const codes = ['require("twice")', require("other").code, require("user").code, 'require("broken")', 'require("esm")'];
    exports.refused = () => JSON.stringify([
      ...codes.map((code) => { try { load(code, "/made.js"); return "ran"; } catch (error) { return error.message; } }),
      String(globalThis.ranEarly),
    ]);`,
  "parent.js": "if (!module.parent) console.log('main'); exports.isSame = module.parent === require.main;",
  "entry.js": "require('./parent'); exports.isMain = module.parent === null;",
  "entry.mjs": "import './parent.js';",
};
for (const [name, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
}

it("runs the text with its module, and the packages that the program's texts name", { timeout: 300_000 }, async () => {
  const options = { ir: true, platform: "node", prefer: "quick-build", allowJs: true } as const;
  const compiled = await exportsOf(
    await compileProjectApart(join(root, "main.mjs"), { ...options, skipSemanticDiagnostics: true }),
  );
  const expected = (createRequire(import.meta.url)(join(root, "program.js")) as { result(): string }).result();
  expect(JSON.parse(compiled.result!() as string)).toEqual(JSON.parse(expected));
  // Names with two meanings, and modules that can't be there without a trace, are left out.
  const refusal = (name: string) => `js2 does not have one module '${name}' for a text that is known only at run time`;
  expect(JSON.parse(compiled.refused!() as string)).toEqual([
    ...["twice", "twice", "single", "broken", "esm"].map(refusal),
    "undefined",
  ]);
});

it.each([
  ["entry.js", true],
  ["entry.mjs", false],
])("knows that a file has a parent where only CommonJS files load it: %s", (name, isKnown) => {
  const entry = join(root, name);
  const resolver = new ModuleResolver(root, { target: "standalone", platform: "node", allowJs: true });
  const { files } = resolveCjsLoaderGraph(entry, root, resolver, { exportsEntry: true, hasSystem: true });
  const text = files["./parent.js"]!;
  expect(files[`./${name}`]!.includes("null === null")).toBe(isKnown);
  expect(text.includes("parent: { children: []")).toBe(isKnown);
  expect(text.includes("module.parent ===")).toBe(false);
});
