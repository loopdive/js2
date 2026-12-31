// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10058 — A text given to another realm finds the built-ins its functions name beside its own variables, in a strict
// Script too; and a Date of another realm is converted to a text where no hint asks for a Number.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { agreesInTwoRealms, inTwoRealms, OTHER, PRELUDE } from "./helpers/two-realms.js";

const SLOW = 300_000;

/** The texts bind the names that the Script binds too (`object`, `seen`). */
const GETTER = `
var seen = "outer";
var object = other.eval(\`
var object = {};
var seen = false;
Object.defineProperty(object, "x", { get: () => { seen = true; return Math.max(1, 2); } });
object;
\`);
out = [other.eval("seen;"), object.x, other.eval("seen;"), seen].join();
out += ";" + [object instanceof other.Object, object instanceof Object].join();`;

const OWN_WITH = `
other.Set = 5;
with (other) { out = [typeof Map, Set, Object === other.Object, Math.max(1, 2)].join(); }
out += ";" + typeof Set;`;

const DATES: Readonly<Record<string, string>> = {
  "adds and compares a Date of either realm as a text": `
function converted(D) {
  var text = new D(2010, 1, 1).toString();
  return [new D(2010, 1, 1) + 5 === text + "5", new D(2010, 1, 1) == text, new D(2010, 1, 1) - 0 === new D(2010, 1, 1).getTime()].join();
}
out = converted(Date) + ";" + converted(other.Date);`,
  "asks the methods the program gives such a Date in that order": `
function converted(D) {
  var number = new D(2010, 1, 1), text = new D(2010, 1, 1);
  number.valueOf = function () { return 17; };
  text.toString = function () { return 9; };
  return [number + 5 === new D(2010, 1, 1) + "5", number * 2, text + 3, text == 9].join();
}
out = converted(Date) + ";" + converted(other.Date);`,
};

describe("#10058 texts and Dates of another realm", () => {
  it("finds built-ins in a function of a text that writes its own variable", () => agreesInTwoRealms(GETTER), SLOW);

  it(
    "does so in a strict Script, where the text stays sloppy",
    () => agreesWithNode(`"use strict";\n${PRELUDE}\n${OTHER}${GETTER}`, true, runnerOptions(), inTwoRealms),
    SLOW,
  );

  it("finds the built-ins of the other realm in a `with` of the program", () => agreesInTwoRealms(OWN_WITH), SLOW);

  for (const [title, body] of Object.entries(DATES)) it(title, () => agreesInTwoRealms(body), SLOW);

  it(
    "keeps `with` an early error of the program's own strict code",
    async () => {
      const { errors } = await compileAfterRpc(`"use strict";\n${PRELUDE}\n${OTHER}with (other) {}`, runnerOptions());
      expect(errors.map(({ message }) => message).join()).toContain("may not include a with statement");
    },
    SLOW,
  );
});
