// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6946: the own keys of an instance are the properties that its constructor and its methods wrote.
import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const PRELUDE = `function T() { }
T.prototype.v = null;
T.prototype.set = function (x) { this.v = x; };
function U(a) { this.a = a; }
U.prototype.m = function () { return 1; };
`;

const ROWS: Record<string, string> = {
  objectKeysOwnExpando: `var t = new T(); t.set(5); return Object.keys(t).join("|");`,
  objectKeysNoOwnWrite: `var t = new T(); return Object.keys(t).length + ":" + Object.keys(t).join("|");`,
  objectValuesOwnExpando: `var t = new T(); t.set(5); return Object.values(t).join("|");`,
  objectEntriesOwnExpando: `var t = new T(); t.set(5); return JSON.stringify(Object.entries(t));`,
  forInOwnExpando: `var t = new T(); t.set(5); var s = ""; for (var k in t) s += k + ";"; return s;`,
  getOwnPropertyNamesOwnExpando: `var t = new T(); t.set(5); return Object.getOwnPropertyNames(t).join("|");`,
  getOwnPropertyNamesNoOwnWrite: `var t = new T(); return String(Object.getOwnPropertyNames(t).length);`,
  getOwnPropertyDescriptorOwnExpando: `var t = new T(); t.set(5); var d = Object.getOwnPropertyDescriptor(t, "v"); return d ? d.value + "," + d.enumerable : "undef";`,
  hasOwnPropertyOwnExpando: `var t = new T(); t.set(5); return t.hasOwnProperty("v") + "," + Object.keys(t).join("|");`,
  jsonStringifyDirectWrite: `var t = new T(); var a = JSON.stringify(t); t.v = 5; return a + "|" + JSON.stringify(t);`,
  ctorFieldPlusExpandoKeys: `var u = new U(3); u.b = 4; return Object.keys(u).join("|") + "/" + JSON.stringify(u);`,
  ctorFieldValuesEntries: `var u = new U(3); return Object.keys(u).join("|") + "/" + Object.values(u).join("|") + "/" + JSON.stringify(Object.entries(u));`,
  ctorFieldDescriptor: `var u = new U(3); var d = Object.getOwnPropertyDescriptor(u, "a"); return (d ? d.value + "," + d.writable : "undef") + "," + Object.getOwnPropertyDescriptor(u, "m");`,
};

describe("#6946 the own keys of an instance", () => {
  it.each(Object.entries(ROWS))("%s answers as Node", async (_, body) => {
    const source = `${PRELUDE}export function main() { ${body} }`;
    const exports = await js2Exports(source, { allowJs: true, skipSemanticDiagnostics: true });
    expect(exports.main!()).toBe(nodeExports(source).main!());
  });
});
