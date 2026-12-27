// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const PROGRAM = `var out = "";
function keys(o) { var r = []; for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) r.push(k); return r.join(); }
function all(o) { var r = ""; for (var k in o) r += k + "."; return r; }
function walk(v) { out += all(v) + "|" + keys(v) + ";"; }
`;
const VALUES = `["", "abc", "a\\u{1F600}", "0123456789ab", 5, NaN, true, false, 7n, Symbol("s"), null, undefined, { a: 1, b: 2 }, [7, 8], function () {}]`;
const ROWS: readonly (readonly [string, string])[] = [
  ["texts, numbers and Booleans beside objects", `${VALUES}.forEach(walk);`],
  ["where the program holds String objects", `walk(new String("xy")); ${VALUES}.forEach(walk);`],
  [
    "keys that the program adds to a prototype",
    `String.prototype.extra = 1; Number.prototype.more = 2; Object.prototype.root = 3; ["ab", 5, true, { a: 1 }].forEach(walk);`,
  ],
  [
    "a text from parsed JSON, left in the middle",
    `var o = JSON.parse('{"exports":"./index.ts","n":1}'); for (var k in o) walk(o[k]); for (var i in o.exports) { out += i; if (i === "2") break; }`,
  ],
];

describe("#10079 for-in over an untyped value that is a primitive", () => {
  it.each(ROWS)("%s", (_, source) => agreesWithNode(PROGRAM + source, false, runnerOptions(), freshRealmOut));
});
