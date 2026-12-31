// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7294 — the descriptors of the methods and getters of built-in prototypes, and the methods read as values.
import { describe, expect, it } from "vitest";
import { scriptLines } from "./helpers/script-lines.js";

const VALUE_CASES: Record<string, string> = {
  "method descriptor and identity (Array.prototype.slice)": `var d = Object.getOwnPropertyDescriptor(Array.prototype, "slice");
if (d.value !== Array.prototype.slice) throw "mismatch";
if (d.writable !== true || d.enumerable !== false || d.configurable !== true) throw "mismatch";
if (Object.getOwnPropertyDescriptor(Array.prototype, "slice").value !== d.value) throw "mismatch";`,
  "String and Date members": `var s = Object.getOwnPropertyDescriptor(String.prototype, "toLocaleUpperCase");
if (s.value !== String.prototype.toLocaleUpperCase) throw "mismatch";
var t = Object.getOwnPropertyDescriptor(Date.prototype, "getTimezoneOffset");
if (t.value !== Date.prototype.getTimezoneOffset) throw "mismatch";
if (t.writable !== true || t.enumerable !== false) throw "mismatch";
if (Date.prototype.getTime === Date.prototype.getDay) throw "mismatch";`,
  "getter descriptor (RegExp.prototype.global)": `var g = Object.getOwnPropertyDescriptor(RegExp.prototype, "global");
if (typeof g.get !== "function" || g.set !== undefined) throw "mismatch";
if (g.enumerable !== false || g.configurable !== true) throw "mismatch";`,
  "a mismatching identity still fails": `var d = Object.getOwnPropertyDescriptor(Array.prototype, "slice");
if (d.value !== Array.prototype.splice) throw "mismatch";`,
};

const DESCRIPTORS = `
function show(d) {
  LOG(d === undefined ? "none" : typeof d === "number" ? d : [typeof d.value, typeof d.get, d.writable, d.enumerable, d.configurable].join());
}
show(Object.getOwnPropertyDescriptor(Array.prototype, "hasOwnProperty"));
LOG(RegExp.prototype.global === undefined);
Array.prototype.slice = function () { return 1; };
show(Object.getOwnPropertyDescriptor(Array.prototype, "slice"));
LOG(Object.getOwnPropertyDescriptor(Array.prototype, "slice").value());`;

describe("#7294 the members of built-in prototypes", () => {
  it.each(Object.entries(VALUE_CASES))("%s", async (_name, source) => {
    // `scriptLines` compares with Node, also whether the script throws.
    await scriptLines(`${source}\nLOG("ok");`);
  });

  it("of a name it does not have, of a getter read as a value and of a method that the script replaced", async () => {
    expect(await scriptLines(DESCRIPTORS)).toEqual(["none", "true", "function,undefined,true,false,true", "1"]);
  });

  it("asked of an `Object` of the script's own", async () => {
    const source = `var Object = { getOwnPropertyDescriptor: function () { return 7; } };
      LOG(Object.getOwnPropertyDescriptor(Array.prototype, "slice"));`;
    expect(await scriptLines(source)).toEqual(["7"]);
  });
});
