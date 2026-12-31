// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6655: the keys, values, entries and descriptors of a class instance, whatever the class is called.
import { expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

it.each(["OrdinaryUser", "__fnctor_User"])("#6655 an instance of %s lists its fields as in Node", async (name) => {
  const source = `class ${name} {
  constructor() { this.$user = 7; this.ordinary = 3; }
}
export function main() {
  var value = new ${name}();
  var descriptor = Object.getOwnPropertyDescriptor(value, "$user");
  var entries = Object.entries(value);
  return Object.keys(value).join("|") + "/" + Object.values(value).join("|") + "/" +
    entries.length + ":" + entries[0][0] + ":" + entries[0][1] + "|" + entries[1][0] + ":" + entries[1][1] + "/" +
    (descriptor ? descriptor.value + "," + descriptor.enumerable + "," + descriptor.writable + "," + descriptor.configurable : "missing");
}`;
  const exports = await js2Exports(source, { allowJs: true, skipSemanticDiagnostics: true });
  expect(exports.main!()).toBe(nodeExports(source).main!());
});
