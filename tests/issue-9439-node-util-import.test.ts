// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9439 — `util` and `process` of Node in a program and in its CommonJS packages, and what comes with them.

import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { shippedFiles, wholeModules } from "../src/node-library/library-text.js";
import { moduleUsesOf } from "../src/node-library/outline.js";
import { SHIPPED_LIBRARY } from "../src/node-library/shipped-library.js";

describe("#9439 what a file takes of a module", () => {
  it.each([
    ["a default import by its members", `import util from "util"; util.inspect(util.types);`, ["inspect", "types"]],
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
  ])("all for %s", (_, text) => {
    expect(moduleUsesOf("a.ts", text).get("util")).toBe("all");
  });
});

describe("#9439 what comes with a member", () => {
  const held = (id: string, ...members: string[]) => {
    const { files, bindings } = shippedFiles(SHIPPED_LIBRARY, new Map([[id, new Set(members)]]), () => false);
    return { files: files.map((file) => file.id).sort(), bindings: bindings.map(({ name }) => name) };
  };

  it("holds a file and a binding only for who asks for them", () => {
    const { files, bindings } = held("util", "types");
    expect(files).toEqual(["internal/util", "internal/util/debuglog", "internal/util/types", "util"]);
    expect(bindings).not.toContain("config");
    expect(held("util", "inspect").files).toContain("internal/util/inspect");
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
  // A test worker has not the memory for it.
  const helper = fileURLToPath(new URL("helpers/run-on-ir-path.ts", import.meta.url));
  const flags = ["--max-old-space-size=4096", "--import", "tsx", helper, program];
  const { stdout } = await promisify(execFile)(process.execPath, flags);
  expect(JSON.parse(stdout)).toEqual({
    printed: `{ a: 1, b: [ 1, 'x', null ], c: Map(1) { 1 => { d: 2 } } }
"it's" [ 1.5, -0, undefined ] Point { x: 1 } 1970-01-01T00:00:00.000Z /a/g
x is 42, {"a":[1]} true
`,
    errors: [],
  });
});
