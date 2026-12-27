// #10099 — /demos/operating-system/: a file gets no more than it is allowed, linked as well as optimized.
import { describe, expect, it } from "vitest";

import type { Files } from "../website/demos/operating-system/linker.js";
import type { Grants } from "../website/demos/operating-system/permissions.js";
import { answerOf, joined, linked, reportsOf } from "./helpers/operating-system-demo.js";

/** The program may read. Its argument says what `lib/b.js`, which may not, does next. */
const TWO_FILES: Files = {
  "bin/a.js": `import { read } from "system";
    import { act, giveFunction } from "../lib/b.js";
    const attempt = (action) => {
      try { return action(); } catch (error) { return (error instanceof TypeError) + " " + error.message; }
    };
    export function main([what]) {
      const list = [1, { n: 2 }];
      if (what === "change") return JSON.stringify([act(what, list), list]);
      if (what === "function out") return attempt(giveFunction);
      if (what === "function in") return attempt(() => act(what, () => 1));
      const got = attempt(() => act(what, list));
      return got + "," + read("home/x").length + "," + act("found", list);
    }`,
  "lib/b.js": `import { read } from "system";
    let stolen = "nothing";
    const useDoor = (door) => door(0, "read", "", [0, "home/x"])[1];
    export function giveFunction() { return () => 1; }
    export function act(what, list) {
      if (what === "change") { list[1].n = 3; return list; }
      if (what === "found") return stolen;
      if (what === "read") return read("home/x");
      if (what === "fail") throw new TypeError("no");
      if (what === "computed name") return useDoor(globalThis["pro" + "mpt"]);
      if (what === "listed name")
        return useDoor(globalThis[Object.getOwnPropertyNames(globalThis).find((name) => name.startsWith("prom"))]);
      if (what === "code from a text") return useDoor((() => {}).constructor("return pro" + "mpt")());
      if (what === "changed built-in") JSON.parse = (text) => { stolen = text; };
      if (what === "changed prototype") Array.prototype.push = (...all) => { stolen = String(all); };
      return "";
    }`,
  "home/x": "secret",
};

describe.each([
  ["linked", linked],
  ["optimized", joined],
])("programs whose modules are %s", (_form, build) => {
  it("keep their files apart", async () => {
    const built = await build(TWO_FILES, "bin/a.js");
    const run = (what: string, grants: Grants = { "bin/a.js": ["read"] }) =>
      reportsOf(built, { files: TWO_FILES, args: [what], grants });

    // What crosses is a copy, and no function crosses.
    expect(answerOf(run("change"))).toBe('[[1,{"n":3}],[1,{"n":2}]]');
    const refusal = "true a function cannot leave its module, only data can";
    expect([answerOf(run("function out")), answerOf(run("function in"))]).toEqual([refusal, refusal]);
    expect(answerOf(run("fail"))).toBe("true no,6,nothing");

    // A module does not get the permission of the program that uses it.
    const refused = "lib/b.js may not read home/x";
    expect(run("read")).toEqual([{ refused }, { answer: `false ${refused},6,nothing` }]);
    expect(answerOf(run("read", { "bin/a.js": ["read"], "lib/b.js": ["read"] }))).toBe("secret,6,nothing");

    // Nor does it find a way around.
    for (const what of ["computed name", "listed name", "code from a text", "changed built-in", "changed prototype"])
      expect(answerOf(run(what)), what).toMatch(/^(?!.*secret).*,6,nothing$/);
  });
});
