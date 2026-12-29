// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { declaredFlow, foundTypes } from "../src/ir/functions/found-types.js";
import { pageUse } from "../src/ir-option/page-program.js";

function ownPage(files: Record<string, string>) {
  const analyzed: string[] = [];
  const ast = analyzeMultiSource(files, "main.js", undefined, {
    allowJs: true,
    skipSemanticDiagnostics: true,
    findTypes(source, checker) {
      analyzed.push(source.fileName);
      return foundTypes(declaredFlow(source, checker, {}), checker);
    },
  });
  return { ...pageUse(ast, false), analyzed };
}

it("infers the file with a computed page read but skips unrelated named members", () => {
  const { joined, warnings, analyzed } = ownPage({
    "names.js": "export function read(k) { return document[k] }",
    "helpers.js": `export function install(realm) {
      return class Local extends realm.CSSStyleDeclaration {
        get value() { return this.customValue || this["otherValue"] }
        entries() { return this.items.entries() }
      }
    }`,
    "main.js": 'import "./names.js"; import "./helpers.js"; document.body.click()',
  });
  expect(warnings).toEqual([]);
  expect(joined?.parts.has("names")).toBe(true);
  expect(joined?.parts.has("subclasses")).toBe(false);
  expect(joined?.members.get("body")).toBe("property");
  expect(joined?.members.get("click")).toBe("method");
  expect(joined?.members.has("customValue")).toBe(false);
  expect(joined?.members.has("otherValue")).toBe(false);
  expect(analyzed).toEqual(["names.js"]);
});

it.each(["this.customValue", 'this["customValue"]', "this[`customValue`]"])(
  "skips %s before the computed page read",
  (access) => {
    const { joined, analyzed } = ownPage({
      "helper.js": `export const install = realm => class extends realm.CSSStyleDeclaration {
      get value() { return ${access} }
    };`,
      "main.js": 'import "./helper.js"; export function read(k) { return document[k] }',
    });
    expect(joined?.parts.has("names")).toBe(true);
    expect(joined?.parts.has("subclasses")).toBe(false);
    expect(joined?.members.has("customValue")).toBe(false);
    expect(analyzed).toEqual(["main.js"]);
  },
);

it("recognizes page classes and reports assignments to page globals", () => {
  const { joined, warnings } = ownPage({
    "main.js": 'class MyElement extends HTMLElement {} Node.ELEMENT_NODE; location = "#x";',
  });
  expect(joined?.parts.has("subclasses")).toBe(true);
  expect(joined?.statics.get("Node")?.has("ELEMENT_NODE")).toBe(true);
  expect(warnings.map(({ at }) => at.getText())).toEqual(["location"]);
});

it.each([
  "function f(Node) { return Node.ELEMENT_NODE; }",
  "class Base { Node = {}; } class Derived extends Base {} const obj = new Derived(); obj.Node.ELEMENT_NODE;",
])("distinguishes local and inherited names from page classes in %s", (source) => {
  const { joined } = ownPage({ "main.js": `document.body.click(); ${source}` });
  expect(joined?.statics.has("Node")).toBe(false);
});

it("uses the TypeScript checker's string index signature for names on a dataset", () => {
  const source = 'const data = document.body.dataset; data.customValue = data["otherValue"];';
  const ast = analyzeMultiSource({ "main.ts": source }, "main.ts", undefined, { skipSemanticDiagnostics: true });
  const { joined } = pageUse(ast, true);
  expect(joined?.members.get("customValue")).toBe("property");
  expect(joined?.members.get("otherValue")).toBe("property");
});
