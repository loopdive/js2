// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

// The ordinary array starts with room for at most 16 elements. A match
// must include group zero and own every capture, even an absent one.
const body = String.raw`
var out = "";
function put(value) { out += value + ";"; }
function check(n) {
  var re = new RegExp("(a)".repeat(n) + "(z)?", "g");
  var input = "-" + "a".repeat(n);
  var m = re.exec(input);
  put(m.length); put(m[0]); put(m[n]); put(m.index); put(m.input);
  put(re.lastIndex); put(m[n+1] === undefined); put(n+1 in m);
  put(Object.getOwnPropertyNames(m).join("|"));
  var missing = Object.getOwnPropertyDescriptor(m, String(n+1));
  put(missing.writable && missing.enumerable && missing.configurable);
  // Appending uses the occupied size. The next match must own its storage.
  var next = re.exec("-".repeat(n+1) + "a".repeat(n) + "z");
  // Grow next before reflection can move dense elements into the property table.
  put(next.push("more")); put(next[n+2]);
  put(m.push("end")); put(m[n+2]); put(m[n+1]); put(next[n+1]);
  m[1] = "changed"; delete m[2]; put(2 in m); put(next[1]);
  m.length = 1; put(m.join("")); put(next.length);
}
check(13); check(14); check(15); check(31);

var named = /(?<x>a)(?<y>b)?/d.exec("za");
put(named.groups.x); put(named.groups.y);
put(named.indices[1].join(",")); put(named.indices.groups.x === named.indices[1]);
put(named.indices.groups.y); put(2 in named.indices);
var [, present, absent = "default"] = named;
put(present); put(absent);
// A nested call in lastIndex conversion finishes before this search starts.
var reentered = /(?<x>a)?(b*)/dg;
reentered.lastIndex = { valueOf: function () { /(z)(z)/.exec("zz"); return 0; } };
var later = reentered.exec("bb");
put(later[1]); put(later[2]); put(later.indices[1]); put(later.indices[2].join(","));
put("aba".replace(/(a)|(b)/g, "[$1:$2]"));
put(named.groups.x); put(named.indices[1].join(",")); put(named.indices[2]);
var lines = /\r\n|\n/g, match;
while ((match = lines.exec("a\r\nb\nc"))) put(match.index + match[0].length);
put(lines.lastIndex);
var sticky = /a/y;
sticky.lastIndex = 1;
put(sticky.exec("za").index); put(sticky.lastIndex);
Object.defineProperty(sticky, "lastIndex", { writable: false });
try { sticky.exec("zaa"); put("did not throw"); } catch (e) { put(e instanceof TypeError); }
var own = /x/;
own.exec = function (text) { return [text, "own"]; };
put(own.exec("y")[1]);

// The same constructor still gives ordinary arrays holes and a distinct size.
var sparse = new Array(32);
put(sparse.length); put(0 in sparse); put(31 in sparse);
sparse[0] = 4; put(sparse[0]); put(1 in sparse);
`;

it.each(["wasmgc", "linear"] as const)("#9965 fills and preserves RegExp captures on %s", async (backend) => {
  await agreesWithNode(body, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
});
