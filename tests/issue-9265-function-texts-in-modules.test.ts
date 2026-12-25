// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9265) A literal `Function(…)` in programs whose sources are all Modules by their goal, against Node.
import { describe, it } from "vitest";
import { modulesAgreeWithNode } from "./helpers/prepared-module-agreement.js";

const GLOBAL = `const root = Function("return this;")();`;

const PROGRAMS: Record<string, { "entry.mjs": string; [module: string]: string }> = {
  "the global object, and the strict code around the text": {
    "entry.mjs": `${GLOBAL} function strict() { return this; }
      var out = [root === globalThis, strict() === undefined, Function("return typeof this")()].join();`,
  },
  "a key the global object lacks until code stores it": {
    "entry.mjs": `${GLOBAL} var out = typeof root.absent; root.absent = 1; root.absent++; out += root.absent + "," + absent;`,
  },
  "one global object for every module": {
    "a.mjs": `${GLOBAL} root.order = (root.order || "") + "a"; export default null;`,
    "b.mjs": `import "./a.mjs"; new Function("this.order += 'b'")(); export {};`,
    "entry.mjs": `import "./b.mjs"; import "./a.mjs"; ${GLOBAL} var out = root.order;`,
  },
  "a module that imports itself runs once": {
    "entry.mjs": `import * as self from "./entry.mjs"; ${GLOBAL} root.runs = (root.runs || 0) + 1; export const own = 1;
      var out = root.runs + "," + self.own;`,
  },
  "texts that only sloppy code may hold": {
    "entry.mjs": `var out = [Function("a", "a", "return a")(1, 2), Function("await", "return await + 1")(2),
      Function("var static = 3; return static")(), Function("var x = 1; return delete x")()].join();`,
  },
  "a Function that code replaces, and a key it deletes": {
    "entry.mjs": `${GLOBAL} root.key = 1; var out = String(delete root.key) + typeof key;
      globalThis.Function = () => () => "mine"; out += Function("return 1")();`,
  },
  "a declaration of the module is no name of the text": {
    "entry.mjs": `const hidden = 1; var out = Function("return typeof hidden")() + Function("a", "return a + 1")(2);`,
  },
};

describe("#9265 Function texts in modules", () => {
  it.each(Object.entries(PROGRAMS))("%s", async (_what, files) => modulesAgreeWithNode(files));

  // (#8958) A literal direct eval runs in its caller: its text is strict code of the module, whose `var` stays its own.
  it("runs a direct eval as strict code of the module", () =>
    modulesAgreeWithNode({ "entry.mjs": `eval("var x = 1"); var out = typeof x + eval("1 + 1");` }));
});
