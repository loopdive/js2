// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#11062) TypeScript's `import x = require("y")` gives what `require("y")` gives, of CommonJS files and ES modules. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, expect, it } from "vitest";
import { rewriteCjsRequire } from "../src/cjs-rewrite.js";
import { compileProject } from "../src/index.js";
import { printed } from "./helpers/commands-with-threads.js";
import { yieldToRpc } from "./helpers/yield-to-rpc.js";

const root = mkdtempSync(join(tmpdir(), "js2-11062-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const FILES = {
  "package.json": "{}",
  "main.ts": `
    import make = require("./common");
    import same from "./common";
    import type { Shape } from "./es";
    import es = require("./es");
    import named = require("./named.mjs");
    import dual = require("dual");
    import { half } from "dual";
    import types = require("./never");
    import type Erased = require("./never");
    import { again } from "./hands-on";
    import { chain } from "./plain.mjs";
    import assigned = require("./assigned");
    import sameAssigned from "./assigned";
    import shapes = require("./shapes");
    import { loaded } from "./types";
    import type Alias from "./alias";
    import type Space from "./space";
    const constant = require("./es");
    const { default: inner, value } = require("./es");
    console.log(make(), make.member, make === same, make === again);
    console.log(es.value, es.default, constant === es, inner, value, require("./es").default);
    console.log(named, dual.half, half, chain);
    console.log(assigned(), assigned.member, assigned === sameAssigned, require("./module/late.js").n);
    const shape: shapes & Alias & Space.Part = { n: 1 };
    console.log(shape.n, loaded);
    const erased: Erased | types.Kind | Shape | undefined = undefined;
    console.log(erased);
    import("./es").then((loaded) => console.log(loaded.default));`,
  "assigned.ts": `function make() { return "assigned"; } make.member = "member"; export = make;`,
  "shapes.ts": `interface Shape { n: number } export = Shape;`,
  "alias.ts": `type Alias = { n: number }; export default Alias;`,
  "space.ts": `namespace Space { export interface Part { n: number } } export = Space;`,
  "types.ts": `import "./shapes"; import "./alias"; import "./space"; export const loaded = "types";`,
  "module/package.json": `{ "type": "module" }`,
  "module/late.js": `module.exports = { n: 7 };`,
  "hands-on.ts": `export import again = require("./common");`,
  "plain.mjs": `const whole = require("./es"); const { default: own } = require("./es"); export const chain = whole.default + own;`,
  "common.js": `function make() { return "made"; } make.member = "member"; module.exports = make;`,
  "es.ts": `export type Shape = string; export const value = "value"; export default "default";`,
  "named.mjs": `const whole = "whole"; export { whole as "module.exports" }; export default "other";`,
  "never.ts": `console.log("never"); export type Kind = 1;`,
  "missing.ts": `const only = require("only"); const { a } = require("./gone"); console.log(only, a); export {};`,
  "node_modules/only/package.json": `{ "exports": { "import": "./a.mjs" } }`,
  "node_modules/only/a.mjs": `export default "imported";`,
  "node_modules/dual/package.json": `{ "exports": { "import": "./a.mjs", "require": "./a.cjs" } }`,
  "node_modules/dual/a.mjs": `export const half = "imported";`,
  "node_modules/dual/a.cjs": `exports.half = "required";`,
};

for (const [name, text] of Object.entries(FILES)) {
  mkdirSync(dirname(join(root, name)), { recursive: true });
  writeFileSync(join(root, name), text);
}

const compiled = async (entry: string) => {
  const result = await compileProject(join(root, entry), { target: "wasi", prefer: "quick-build" });
  const errors = result.errors.filter(({ severity }) => severity === "error").map(({ message }) => message);
  return { binary: result.binary, errors };
};

it("names a module that no require finds as the program does", { timeout: 60_000 }, async () => {
  const { errors } = await compiled("missing.ts");
  expect(errors).toEqual([expect.stringContaining('"only"'), expect.stringContaining('"./gone"')]);
});

it("gives a program what require gives", { timeout: 120_000 }, async () => {
  const result = await compiled("main.ts");
  expect(result.errors).toEqual([]);
  await yieldToRpc();
  expect(printed(result.binary).split("\n")).toEqual([
    "made member true true",
    "value default true default value default",
    "whole required imported defaultdefault",
    "assigned member true 7",
    "1 types",
    "undefined",
    "default",
    "",
  ]);
});

it.each([
  [`import a = require("b"); a();`, `import a from "b"; a();`],
  [`import a = require("fs"); a;`, `import a from "node:fs"; a;`],
  [
    `export import a = require("b");`,
    `import a from "b";
export { a };`,
  ],
  [`import a = require("b"); import c = a.d;`, `import a from "b"; import c = a.d;`],
  [`import a = require("b"); let c: a.D, d: typeof a;`, undefined],
  [`import type a = require("b");`, undefined],
  [`const a = {}; export = a;`, `const a = {}; export default a;`],
])("rewrites %s", (written, expected) => expect(rewriteCjsRequire(written)).toBe(expected ?? written));

it("names apart what require gives as a whole, and its members", () =>
  expect(
    rewriteCjsRequire(`const a = require("x"), { b } = require("x"), c = require("x").c, f = require("fs");`, {
      specifierOf: (specifier, part) => `${part}:${specifier}`,
    }),
  ).toBe(
    `import a from "whole:x";
import { b } from "members:x";
import { c as c } from "members:x";
import f from "node:fs";`,
  ));
