// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#4773) A function that reads the array it is given, in a program that defines an accessor on another object. The
// shape is `isInAstralSet` of acorn. A property that is defined on the array itself has to be seen.
import { rowsAgreeWithNode } from "./helpers/rows-in-one-module.js";

const PROGRAM = `
var accessorBag: any = { hidden: { configurable: true } };
accessorBag.hidden.get = function () { return 42 }
var host: any = {};
Object.defineProperties(host, accessorBag);
var astralStart = [0, 11, 2, 25, 2, 18];
function isInSet(code: any, set: any) {
  var pos = 0;
  for (var i = 0; i < set.length; i += 2) {
    pos += set[i];
    if (pos > code) { return false }
    pos += set[i + 1];
    if (pos >= code) { return true }
  }
  return false
}
`;

rowsAgreeWithNode([
  ["a plain array", `${PROGRAM}return [0, 5, 11, 12, 40].map((c) => isInSet(c, astralStart)).join() + host.hidden;`],
  [
    "an array with a defined element",
    `${PROGRAM}Object.defineProperty(astralStart, "1", { get: () => 1 });
    return [0, 5, 11, 12, 40].map((c) => isInSet(c, astralStart)).join();`,
  ],
]);
