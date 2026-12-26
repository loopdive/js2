// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9229 — on the Prepared path a global that a computed write creates is called by its name although the program names
// `eval`, and a thrown function that its catch parameter calls gets the global object as `this`.
import { describe, expect, it } from "vitest";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { preparedOptions, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SLOW = 300_000;
/** `body` with `is(actual, expected)`, once as written and once with a wrong expectation at the end. */
async function holds(body: string) {
  const is = `function is(actual, expected) { if (actual !== expected) throw String(actual); }\n`;
  expect(await runPrepared(is + body, runnerOptions())).toBe("returned");
  expect(await runPrepared(`${is}${body}\nis(1, 2);`, runnerOptions())).toBe("threw");
}

describe("#9229 — calls that pass no receiver", () => {
  it.each([
    [
      "a global of a computed write beside a direct eval in a function",
      `var c = 0; function g(s) { return eval(s); } this["beep"] = function () { return ++c; };
is(beep(), 1); is(this["beep"](), 2); is(typeof beep, "function");`,
    ],
    [
      "a global of a computed write that an eval in a function hides there",
      `is(typeof beep, "undefined"); this["beep"] = function () { return 1; };
function g() { eval("var beep = 9"); return beep; } is(g(), 9); is(beep(), 1);`,
    ],
    [
      "a thrown declaration that writes through this",
      `function foo() { this.made = "i"; } try { throw foo; } catch (e) { e(); } is(made, "i"); is(this.made, "i");`,
    ],
    [
      "a thrown function expression",
      `try { throw function () { this.made = 2; }; } catch (e) { e(); } is(this.made, 2);`,
    ],
    [
      "a strict thrown function, whose this is undefined",
      `function foo() { "use strict"; return this; } try { throw foo; } catch (e) { is(e(), undefined); }`,
    ],
  ])("%s", (_name, body) => holds(body), SLOW);

  it(
    "refuses the call of a namespace import, which no function declares",
    async () => {
      const files = {
        "./a.js": `import * as ns from "./b.js"; try { ns(); } catch (e) { console.log(e.name); }`,
        "./b.js": `export var x = 1;`,
      };
      const { errors } = await compileMulti(files, "./a.js", preparedOptions());
      expect(errors.map(({ message }) => message).join()).toContain("ns reads the namespace of");
    },
    SLOW,
  );
});
