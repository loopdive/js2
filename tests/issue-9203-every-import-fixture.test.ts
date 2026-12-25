// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9203) The modules an `import()` finds: from a literal eval in a subdirectory, by a specifier put together from pieces,
// and the Script's own file, which runs once more as a module.
import { describe, expect, it } from "vitest";
import { computedFixtureSpecifiers, discoverFixtureGraph } from "../scripts/test262-fixture-graph.mjs";
import { moduleBesideScript } from "../src/shared/contracts/typed-module.js";
import { scriptPrints } from "./helpers/prepared-module-agreement.js";

const DIRECTORY = "language/expressions/dynamic-import";

describe("#9203 the modules an import() finds", () => {
  it("resolves the import() of an eval beside the file that holds the eval", () =>
    scriptPrints(
      `eval("import('./m.js')").then((ns) => console.log("" + ns.where));`,
      {
        "a/b/m.js": `export const where = "beside";`,
        "m.js": `export const where = "at the root";`,
      },
      "beside\n",
      "a/b/entry.js",
    ));

  it("resolves the import() of a Function text beside the module that holds it", () =>
    scriptPrints(
      `import("../b/m.js").then((ns) => ns.load()).then((ns) => console.log("" + ns.where));`,
      {
        "b/m.js": `export const load = Function("return import('./n.js')");`,
        "b/n.js": `export const where = "beside";`,
      },
      "beside\n",
      "a/entry.js",
    ));

  it("runs the Script's own file once more, as a module", async () => {
    const entry = `
      globalThis.runs = (globalThis.runs || 0) + 1;
      console.log("runs " + globalThis.runs, typeof this);
      if (globalThis.runs === 1)
        Promise.all([import("./entry.js"), import("./entry.js")]).then(([a, b]) => console.log(a === b));
    `;
    await scriptPrints(entry, { [moduleBesideScript("entry.js")]: entry }, "runs 1 object\nruns 2 undefined\ntrue\n");
  });

  it("calls a function that the Script declares", () =>
    scriptPrints(
      `function own(value) { return "own " + value; }
       function mine() { return "mine"; }
       mine = () => "replaced";
       import("./m.js").then((ns) => console.log(ns.text));`,
      { "m.js": `export const text = own(1) + " " + mine();` },
      "own 1 replaced\n",
    ));
});

describe("#9203 the fixtures a test262 file may load", () => {
  it("takes the files whose end the source spells", () => {
    const siblings = () => ["a_FIXTURE.js", "a-other_FIXTURE.js", "a.js"];
    const source = `import(start + "-other_FIXTURE.js");`;
    expect(computedFixtureSpecifiers(source, siblings)).toEqual(["./a-other_FIXTURE.js"]);
    expect(computedFixtureSpecifiers(`import("./b" + "_FIXTURE.js")`, siblings)).toEqual([]);
  });

  it("supplies a Script's own file as a module, and a module's not", () => {
    const own = (flags: string) =>
      Object.keys(
        discoverFixtureGraph(`${DIRECTORY}/probe.js`, `/*---\nflags: [${flags}]\n---*/\nimport("./probe.js");`)
          .dynamicFixtureFiles,
      );
    expect(own("async")).toEqual([`./${moduleBesideScript(`${DIRECTORY}/probe.js`)}`]);
    expect(own("module, async")).toEqual([]);
  });
});
