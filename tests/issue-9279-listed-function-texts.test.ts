// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#9279) Function constructors and function texts that a loop takes from a list, against Node.
import { describe, it } from "vitest";
import { printsAsNode } from "./helpers/prepared-print-agreement.js";

const agree = (rows: Record<string, string>) => {
  for (const [title, source] of Object.entries(rows))
    for (const directive of ["", '"use strict";\n'])
      it(`${title}${directive && ", in strict code"}`, () => printsAsNode(`${directive}${source}\nprint("end");`));
};

describe("#9279 dynamic functions of a list", () => {
  agree({
    "calls each constructor of a list with a text": `
      const AF = (async function () {}).constructor, GF = (function* () {}).constructor;
      const F = Function, own = function (text) { return "own " + text; };
      for (const make of [F, AF, GF, own]) {
        const made = make("return 1");
        print(JSON.stringify([typeof made, String(made), make === F ? made() : ""]));
      }
      for (const make of [Function, AF, GF])
        for (const run of [() => make("#!\\n_", ""), () => new make("#!\\n_")])
          try { run(); print("made"); } catch (e) { print(e instanceof SyntaxError); }`,
    "runs the text of each element": `
      var rows = [{ name: "a", text: "1 + 1" }, { name: "b", text: "this === globalThis" }, { name: "c", text: "missing" }];
      rows.forEach((row) => {
        try { row.value = new Function("return " + row.text)(); } catch (e) { row.value = e.name; }
        print(row.name + " " + row.value);
      });
      ["6 * 7", "typeof rows"].forEach(function (text) { print(String(Function("return " + text)())); });`,
  });
});
