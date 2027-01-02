// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#11062) TypeScript's `import x = require("y")` gives what `require("y")` gives, of CommonJS files and ES modules. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    import es = require("./es");
    import named = require("./named.mjs");
    import type Erased = require("./never");
    import { again } from "./hands-on";
    const constant = require("./es");
    const { value } = require("./es");
    console.log(make(), make.member, make === same, make === again);
    console.log(es.value, es.default, constant === es, value);
    console.log(named);
    const erased: Erased | undefined = undefined;
    console.log(erased);`,
  "hands-on.ts": `export import again = require("./common");`,
  "common.js": `function make() { return "made"; } make.member = "member"; module.exports = make;`,
  "es.ts": `export const value = "value"; export default "default";`,
  "named.mjs": `const whole = "whole"; export { whole as "module.exports" }; export default "other";`,
  "never.js": `console.log("never");`,
};

it("gives a program what require gives", { timeout: 120_000 }, async () => {
  mkdirSync(root, { recursive: true });
  for (const [name, text] of Object.entries(FILES)) writeFileSync(join(root, name), text);
  const result = await compileProject(join(root, "main.ts"), { target: "wasi", prefer: "quick-build" });
  expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
  await yieldToRpc();
  expect(printed(result.binary)).toBe("made member true true\nvalue default true value\nwhole\nundefined\n");
});

it.each([
  [`import a = require("b");`, `import a from "b";`],
  [`import a = require("fs");`, `import a from "node:fs";`],
  [`export import a = require("b");`, `import a from "b";\nexport { a };`],
  [`import type a = require("b");`, `import type a = require("b");`],
  [`import a = require("b"); import c = a.d;`, `import a from "b"; import c = a.d;`],
])("rewrites %s", (written, expected) => expect(rewriteCjsRequire(written)).toBe(expected));
