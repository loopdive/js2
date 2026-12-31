// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#6618 a class through a property-access method call, across the link", () => {
  itAnswersAsNode([
    [
      "module-local: a class value called through a property access is UNCHANGED by this fix (known residual)",
      `  class C { constructor(y) { this.y = y; } }
  const NS = { C: C };
let __s = "";
export function prepare() { try { __s = "" + ((function(){ try { NS.C(); return "no-throw"; } catch (e) { return (e instanceof TypeError) + "/" + (e.constructor === TypeError); } })()); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
export function at(i) { return __s.charCodeAt(i); }`,
      [["prepare"], ["at", 0], ["at", 1], ["at", 2], ["at", 3], ["at", 4], ["at", 5], ["at", 6], ["at", 7]],
    ],
    [
      "module-local: an object-literal method still calls (unaffected control)",
      `const obj = { om() { return "objmeth"; } };
    let __s = "";
    export function prepare() { try { __s = "" + (obj.om()); } catch (e) { __s = "!" + (e && e.message ? e.message : e); } return __s.length; }
    export function at(i) { return __s.charCodeAt(i); }`,
      [["prepare"], ["at", 0], ["at", 1], ["at", 2], ["at", 3], ["at", 4], ["at", 5], ["at", 6]],
    ],
  ]);
});
