// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9014) JSON and text modules on the strict Prepared entry; Node answers for JSON, and has no text modules.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { discoverFixtureGraph } from "../scripts/test262-fixture-graph.mjs";
import { compileProject } from "../src/index.js";
import { typedModuleName, typedModuleSource } from "../src/shared/contracts/typed-module.js";
import {
  modulesAgreeWithNode,
  modulesAnswer,
  modulesPrintAsNode,
  modulesRefusal,
  scriptPrintsAsNode,
} from "./helpers/prepared-module-agreement.js";

const DATA = `{ "b": [1, -0, 2.5e3, null, true], "a": { "2": "x", "1": "y" }, "__proto__": { "z": 1 }, "a b": "\\u2028\\ud800" }`;

describe("#9014 a JSON module", () => {
  it("is the value of the file", () =>
    modulesAgreeWithNode({
      "entry.mjs": `
import data from "./data.json" with { type: "json" };
var out = JSON.stringify(data) + Object.is(data.b[1], -0) + Object.keys(data) + Object.keys(data.a)
  + (Object.getPrototypeOf(data) === Object.prototype) + Object.isExtensible(data) + data["a b"].length;`,
      "data.json": DATA,
    }));

  for (const [kind, text] of Object.entries({
    number: "-1.5",
    string: `"a\\nb"`,
    null: " null\n",
    array: "[[], {}, [1]]",
    false: "false",
    "number beyond the range of a double": "[1e999, -1e999, 5e-324]",
    "value after a byte order mark": "\ufeff[1]",
  }))
    it(`holds a ${kind}`, () =>
      modulesAgreeWithNode({
        "entry.mjs": `import v from "./v.json" with { type: "json" }; var out = typeof v + JSON.stringify(v) + String(v);`,
        "v.json": text,
      }));

  it("is one object for every importer, which each may change", () =>
    modulesAgreeWithNode({
      "entry.mjs": `
import first, { default as second } from "./data.json" with { "type": "json" };
import * as ns from "./data.json" with { type: "json" };
import { seen } from "./other.mjs";
seen.added = 1;
var out = [first === second, first === seen, ns.default === first, first.added, Object.getOwnPropertyNames(ns)].join();`,
      "other.mjs": `import data from "./data.json" with { type: "json" }; export { data as seen };`,
      "data.json": DATA,
    }));

  it("is re-exported", () =>
    modulesAgreeWithNode({
      "entry.mjs": `import { data } from "./other.mjs"; var out = String(data.n);`,
      "other.mjs": `export { default as data } from "./data.json" with { type: "json" };`,
      "data.json": `{ "n": 7 }`,
    }));

  it("loads by import(), whose attributes the run time reads", () =>
    scriptPrintsAsNode(
      `
const say = (name, options) => (e) => console.log(name, e.constructor.name);
const of = (name, options) => import("./data.json", options).then((m) => console.log(name, m.default.n), say(name));
const type = "json";
of("literal", { with: { type: "json" } })
  .then(() => of("computed", { with: { type } }))
  .then(() => of("none"))
  .then(() => of("empty", { with: {} }))
  .then(() => of("empty type", { with: { type: "" } }))
  .then(() => of("other type", { with: { type: "css" } }))
  .then(() => of("not a string", { with: { type: { toString() { console.log("asked"); return "json"; } } } }))
  .then(() => of("other key", { with: { kind: "json" } }))
  .then(() => import("./code.mjs", { with: { type: "json" } }).catch(say("code as JSON")))
  .then(() => import("./data.json", { with: { type: "json" } }))
  .then((a) => import("./data.json", { with: { type } }).then((b) => console.log(a === b)));`,
      { "data.json": `{ "n": 7 }`, "code.mjs": "export const n = 1;" },
    ));

  it("refuses a second attribute, which Node ignores against AllImportAttributesSupported", () =>
    modulesAnswer(
      {
        "entry.mjs": `var out = "";
import("./data.json", { with: { type: "json", kind: "json" } }).catch((e) => console.log(e.constructor.name));`,
        "data.json": "1",
      },
      "",
    ));

  it("rejects an import() of a file that is no JSON", () =>
    scriptPrintsAsNode(
      `import("./bad.json", { with: { type: "json" } }).catch((e) => console.log(e instanceof SyntaxError));`,
      { "bad.json": "{ notJson: 0 }" },
    ));

  it("runs before its importer", () =>
    modulesPrintAsNode({
      "entry.mjs": `import v from "./v.json" with { type: "json" }; import "./other.mjs"; console.log("entry", v);`,
      "other.mjs": `import v from "./v.json" with { type: "json" }; console.log("other", v);`,
      "v.json": "1",
    }));
});

describe("#9014 one file under several types", () => {
  const files = { "c.mjs": "export const n = 1;", "d.json": `{ "n": 7 }` };
  const show = `const show = (p) => p.then((m) => console.log(m.n ?? m.default.n), (e) => console.log(e.constructor.name));`;
  const typed = `{ with: { type: "json" } }`;

  for (const [name, calls] of Object.entries({
    "without, then with a type": [`import("./c.mjs")`, `import("./c.mjs", ${typed})`],
    "with, then without a type": [`import("./c.mjs", ${typed})`, `import("./c.mjs")`],
    "options only the run time knows": [`import("./c.mjs", none)`, `import("./c.mjs", ${typed})`],
    "JSON with, then without its type": [`import("./d.json", ${typed})`, `import("./d.json")`],
    "a specifier that is not canonical": [`import("././d.json", asJson)`, `import("./x/../d.json", ${typed})`],
  }))
    it(name, () =>
      scriptPrintsAsNode(
        `${show} const none = {}, asJson = ${typed}; show(${calls[0]}).then(() => show(${calls[1]}));`,
        files,
      ),
    );

  it("a static import beside import() of the same file", () =>
    modulesPrintAsNode({
      "entry.mjs": `import { n } from "./c.mjs"; import d from "./d.json" with { type: "json" }; ${show}
const asJson = ${typed};
show(import("./c.mjs", ${typed})).then(() => show(import("./d.json", asJson))).then(() => console.log(n, d.n));`,
      ...files,
    }));
});

describe("#9014 a program on disk", () => {
  it("imports JSON with its type", async () => {
    const directory = mkdtempSync(join(tmpdir(), "json-modules-"));
    try {
      writeFileSync(join(directory, "d.json"), `{ "n": 7 }`);
      const entry = join(directory, "entry.ts");
      writeFileSync(
        entry,
        `import d from "./d.json" with { type: "json" }; export function f(): number { return d.n; }`,
      );
      const result = await compileProject(entry);
      expect(result.errors.filter(({ severity }) => severity === "error")).toEqual([]);
      const { instance } = await WebAssembly.instantiate(result.binary as BufferSource, {});
      expect((instance.exports.f as () => number)()).toBe(7);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("#9014 a program that does not link", () => {
  const refusal = (statement: string, json = `{ "n": 7 }`) =>
    modulesRefusal({
      "entry.mjs": statement,
      "data.json": json,
      "code.mjs": "export default 1;",
    });

  it("names an export JSON does not have", async () =>
    expect(await refusal(`import { n } from "./data.json" with { type: "json" }; n;`)).toMatch(
      /n resolves to no binding/,
    ));
  it("imports a file that is no JSON", async () =>
    expect(await refusal(`import v from "./data.json" with { type: "json" }; v;`, "{ notJson: 0 }")).toMatch(
      /resolves to no binding/,
    ));
  it("asks for an attribute no module has", async () => {
    expect(await refusal(`import v from "./code.mjs" with { type: "css" }; v;`)).toMatch(/attribute is not supported/);
    expect(await refusal(`import "./code.mjs" with { kind: "json" };`)).toMatch(/attribute is not supported/);
  });
  it("imports JSON without its type", async () =>
    expect(await refusal(`import v from "./data.json"; v;`)).not.toBe(""));
});

describe("#9014 a text module", () => {
  const code = `throw "never runs"; // "quoted" \\ and \u2028`;
  const asText = (name: string, text: string) => ({
    [typedModuleName(name, "text")]: typedModuleSource(name, text, "text"),
  });

  it("is the text of the file, which is never run", () =>
    modulesAnswer(
      {
        "entry.mjs": `import text from "./code.mjs" with { type: "text" }; import * as ns from "./code.mjs" with { type: "text" };
var out = Object.getOwnPropertyNames(ns) + text;`,
        ...asText("code.mjs", code),
      },
      `default${code}`,
    ));

  it("is another module than the file itself", () =>
    modulesAnswer(
      {
        "entry.mjs": `import text from "./n.mjs" with { type: "text" }; import { n } from "./other.mjs"; var out = text + n;`,
        "other.mjs": `import { n } from "./n.mjs"; export { n };`,
        "n.mjs": "export const n = 1;",
        ...asText("n.mjs", "export const n = 1;"),
      },
      "export const n = 1;1",
    ));

  it("stands beside the module of the same file", () =>
    modulesAnswer(
      {
        "entry.mjs": `import text from "./n.mjs" with { type: "text" }; import n, { twice } from "./n.mjs";
var out = [typeof text, text.length, n, twice(4)].join();`,
        "n.mjs": "export default 1; export function twice(n) { return n * 2; }",
        ...asText("n.mjs", "export default 1;"),
      },
      "string,17,1,8",
    ));
});

describe("#9014 `globalThis` in a program of modules", () => {
  // The `for…in` makes the realm hold the global object's keys: without one, a store of a new key aborts by name.
  it("is no binding of the module that stores a function in it", () =>
    modulesAgreeWithNode({
      "entry.mjs": `import { named } from "./named.mjs"; var held = { global: globalThis };
for (var key in { a: 1 }) var out = key + (held.global.named === named) + globalThis.named();`,
      "named.mjs": `export { named, named as "a name" }; function named() { return 7; } globalThis.named = named;`,
    }));
});

describe("#9014 the fixture graph of a test262 file", () => {
  const graph = (file: string, source: string) => discoverFixtureGraph(file, source);

  it("supplies a file under each type it is requested by", () => {
    const { fixtureFiles, dynamicFixtureFiles } = graph(
      "language/import/import-attributes/probe.js",
      `import a from "./json-value-number_FIXTURE.json" with { type: "json" };
       import b from "./text-javascript_FIXTURE.js" with { type: 'text' };
       import("./json-value-null_FIXTURE.json", { with: { type: "json" } });`,
    );
    const at = (name: string) => `./language/import/import-attributes/${name}`;
    expect(Object.keys(fixtureFiles)).toEqual([
      at(typedModuleName("json-value-number_FIXTURE.json", "json")),
      at(typedModuleName("text-javascript_FIXTURE.js", "text")),
    ]);
    expect(Object.keys(dynamicFixtureFiles)).toContain(at(typedModuleName("json-value-null_FIXTURE.json", "json")));
  });
});
