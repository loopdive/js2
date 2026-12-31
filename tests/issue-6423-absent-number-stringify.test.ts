// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#6423) A property that is missing is the text "undefined", never "NaN", where other objects have a number there.
import { expect, it } from "vitest";
import { answersOfTwoFiles } from "./helpers/two-files.js";

const PROVIDER = `
export function readProp(o) {
  return String(o.maxAge);
}
export function readPropWithField(o) {
  return String(o.path) + "/" + String(o.maxAge);
}
export function tmpl(o) {
  return \`\${o.maxAge}\`;
}
export function plusEmpty(o) {
  return o.maxAge + "";
}
`;

const CASES = {
  "readProp({})": "undefined",
  'readPropWithField({ path: "/" })': "//undefined",
  "readPropWithField({})": "undefined/undefined",
  "tmpl({})": "undefined",
  "plusEmpty({})": "undefined",
  "readProp(Object.assign({}))": "undefined",
  "readProp({ maxAge: 0 })": "0",
  "readProp({ maxAge: NaN })": "NaN",
  "readProp({ maxAge: 5 })": "5",
};

it("missing properties, zero, NaN and a number", async () => {
  const names = "readProp, readPropWithField, tmpl, plusEmpty";
  expect(await answersOfTwoFiles(PROVIDER, names, "", Object.keys(CASES))).toEqual(Object.values(CASES));
}, 300_000);
