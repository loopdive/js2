// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8813 — a call by a bare name passes no receiver: `this` is the global object in sloppy code, `undefined` in strict.
import { describe, expect, it } from "vitest";
import { compileMulti, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;

describe("#8813: in a Script", () => {
  it.each([
    [
      "a counter kept on the global object, as Octane's checkResult",
      `var out = "";
       function check(values) {
         this.result = 0;
         for (var i = 0; i < values.length; i++) this.result += ~~(values[i] * 10);
         if (this.result != 60) out += "bad";
       }
       function run() { check([1, 2, 3]); }
       run(); out += result + "," + this.result;
       var other = { check: check }; result = 1; other.check([1, 2, 3]); out += other.result + "," + result;`,
    ],
    [
      "a key only the function writes",
      `function f(d) { this.kept = d; } function go() { f(3); return 1; } var out = "" + go();`,
    ],
    [
      "a var, an absent key and an update",
      `var count = 7;
       function read() { return this.count + "," + this.never; }
       function bump() { this.n = (this.n || 0) + 1; this.count++; return this.n; }
       function add(k) { this.count += k; delete this.gone; return "count" in this; }
       var out = read() + bump() + bump() + add(2) + count;`,
    ],
    [
      "a nested function, a function variable, an arrow and a function called at once",
      `var total = 4, out = "";
       function outer() { function inner() { this.nested = 9; } inner(); return nested; }
       var late = function () { this.lately = 5; }; late();
       function arrow() { return (() => this.total)(); }
       (function () { this.once = 3; })();
       out += outer() + "" + lately + arrow() + once;`,
    ],
    [
      "strict functions, whose \`this\` is undefined",
      `function strict() { "use strict"; return String(this); }
       function thrower() { "use strict"; this.x = 1; }
       var out = strict(); try { thrower(); } catch (error) { out += error.name; }`,
    ],
    [
      "a constructor that is called with and without new",
      `function plain(v) { this.shared = v; }
       plain("a"); var made = new plain("b"); var out = shared + made.shared;`,
    ],
  ])("%s", async (_, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), SLOW);
});

/** Module code is strict (§11.2.2). `check` holds in Node; its negation must throw, so the program is seen to ask. */
describe("#8813: in a Module", () => {
  it.each([
    [
      "at top level and in a function",
      {},
      `function f() { return this === undefined; } function g() { return f(); }`,
      `f() && g()`,
    ],
    [
      "in a write",
      {},
      `function w() { this.x = 1; } var n = ""; try { w(); } catch (e) { n = e.name; }`,
      `n === "TypeError"`,
    ],
    [
      "in an imported function",
      {
        "a.js": `var ready = 1; export function f() { return this === undefined; } export function g() { return f(); }`,
      },
      `import { f, g } from "./a.js";`,
      `f() && g()`,
    ],
  ])(
    "\`this\` is undefined %s",
    async (_, others, entry, check) => {
      const run = async (condition: string) => {
        const result = await compileMulti(
          { ...others, "main.js": `export {}; ${entry} if (!(${condition})) throw 11;` },
          "main.js",
          { ...runnerOptions(), scriptGoal: undefined, inferModuleStrictArguments: undefined, fileName: undefined },
        );
        expect(requiredPreparedEmission(result), result.errors.map(({ message }) => message).join("\n")).toBeDefined();
        return instantiatePreparedArtifact(result).instance.exports.__module_init as () => void;
      };
      (await run(check))();
      expect(await run(`!(${check})`)).toThrow(WebAssembly.Exception);
    },
    SLOW,
  );
});
