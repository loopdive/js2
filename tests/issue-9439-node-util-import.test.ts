// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9439 — `util` and `process` of Node in a program and in its CommonJS packages, and what comes with them.

import { describe, expect, it } from "vitest";
import { shippedFiles, wholeModules } from "../src/node/library/library-text.js";
import { joinNodeModules } from "../src/node/library/module-files.js";
import { moduleUsesOf } from "../src/node/library/outline.js";
import { SHIPPED_LIBRARY } from "../src/node/library/shipped-library.js";
import { runOnIrPath } from "./helpers/ir-path-program.js";

describe("#9439 what a file takes of a module", () => {
  it.each([
    ["a default import by its members", `import util from "util"; util.inspect(util.types);`, ["inspect", "types"]],
    ["a local function name", `import util from "util"; const f = function util() {}; util.types;`, ["types"]],
    ["a local class name", `import util from "util"; const C = class util {}; util.types;`, ["types"]],
    [
      "a read in a named function",
      `import util from "util"; const f = function inspect() { return util.types; };`,
      ["types"],
    ],
    ["a namespace by its members", `import * as util from "util"; util.inspect(1);`, ["inspect"]],
    ["named imports", `import { inspect as i, types } from "util";`, ["inspect", "types"]],
    ["the default by name", `import { default as util } from "util"; util.inspect(1);`, ["inspect"]],
    ["named exports", `export { inspect } from "util";`, ["inspect"]],
    ["a required module", `const util = require("util"); util.inspect(1);`, ["inspect"]],
    ["a linked require", `import { __cjs_load as f } from "util"; const util = f(); util.inspect(1);`, ["inspect"]],
    ["a value with a fallback", `import u from "util"; const p = u || {}; p.inspect;`, ["inspect"]],
    ["a question for its type", `import u from "util"; typeof u === "object" && u.inspect;`, ["inspect"]],
    ["a file with types", `import u from "util"; const x: string = u.inspect(<any>1);`, ["inspect"]],
  ])("%s", (_, text, members) => {
    expect(moduleUsesOf("a.ts", text).get("util")).toEqual(new Set(members));
  });

  it.each([
    ["a value that is passed on", `import util from "util"; f(util);`],
    ["a computed member", `import util from "util"; util[name];`],
    ["every export", `export * from "util";`],
    ["the default passed on", `export { default } from "util";`],
    ["a pattern with a rest", `import util from "util"; const { inspect, ...rest } = util;`],
    ["an exported variable", `import util from "util"; export const u = util;`],
    ["what an exported function answers", `import util from "util"; export function get() { return util; }`],
    [
      "a name with two meanings",
      `import u from "util"; import p from "path"; f(() => { const u = p; u.join(); }); u.format();`,
    ],
    [
      "functions of one name",
      `import u from "util"; import p from "path"; { function g() { return u; } g().format(); } { function g() { return p; } }`,
    ],
    ["the default of a namespace", `import * as util from "util"; util.default.inspect(1);`],
    ["a member of every object", `import util from "util"; util.hasOwnProperty("inspect");`],
    ["a pattern that is passed on", `import util from "util"; f(({ inspect } = util));`],
    [
      "a require of its own that passes one on",
      `import { __cjs_load as f } from "util"; function require(id) { if (id === "util") return f(); throw id; } const load = (id) => require(id); load("util");`,
    ],
  ])("all for %s", (_, text) => {
    expect(moduleUsesOf("a.ts", text).get("util")).toBe("all");
  });
});

describe("#9439 the program with its modules", () => {
  it("leaves a text that is no program to the compiler", () => {
    for (const text of [`import u from "util"; const { a };`, `import u from "util"; ObjectFreeze();`])
      expect(moduleUsesOf("a.ts", text).get("util")).toEqual(new Set());
  });

  it("reads of a namespace that is passed on also what it lacks", () => {
    const { files } = joinNodeModules({ files: { "a.js": `import * as util from "util"; f(util);` } });
    expect(files["<node-module util>.js"]).toContain('memberOf("aborted")');
    const named = joinNodeModules({ files: { "a.js": `import { aborted } from "util";` } });
    expect(named.files["<node-module util>.js"]).toContain("= nodeModule.aborted;");
  });
});

describe("#9439 what comes with a member", () => {
  const held = (id: string, ...members: string[]) => {
    const { files, bindings } = shippedFiles(SHIPPED_LIBRARY, new Map([[id, new Set(members)]]), () => false);
    return { files: files.map((file) => file.id).sort(), bindings: bindings.map(({ name }) => name) };
  };

  it("holds a file and a binding only for who asks for them", () => {
    const { files, bindings } = held("util", "types");
    expect(files).toEqual(["internal/util/types", "util"]);
    expect(bindings).not.toContain("config");
    expect(held("util", "inspect").files).toContain("internal/util/inspect");
    expect(held("util", "debuglog").files).toContain("internal/util/debuglog");
  });

  it("holds of Node's files what the read members of `process` ask for", () => {
    expect(held("process", "argv", "platform").files).toEqual([]);
    expect(held("process", "emitWarning").files).toContain("internal/process/warning");
    expect(held("process", "on").files).toContain("events");
  });

  it("ships what every module needs whole", () => {
    const { files } = shippedFiles(SHIPPED_LIBRARY, wholeModules(["util", "process"]), () => true);
    expect(files.length).toBeGreaterThan(20);
  });
});

it("#9439 util prints what Node prints", { timeout: 900_000 }, async () => {
  const program = `import util, { inspect } from "node:util";
class Point { x = 1; }
console.log(inspect({ a: 1, b: [1, "x", null], c: new Map([[1, { d: 2 }]]) }));
console.log(util.inspect("it's"), inspect([1.5, -0, undefined]), inspect(new Point()), inspect(new Date(0)), inspect(/a/g));
console.log(util.format("%s is %d, %j", "x", 42, { a: [1] }), String(util.isDeepStrictEqual({ a: [1] }, { a: [1] })));`;
  expect(await runOnIrPath(program)).toEqual({
    printed: `{ a: 1, b: [ 1, 'x', null ], c: Map(1) { 1 => { d: 2 } } }
"it's" [ 1.5, -0, undefined ] Point { x: 1 } 1970-01-01T00:00:00.000Z /a/g
x is 42, {"a":[1]} true
`,
    errors: [],
  });
});
