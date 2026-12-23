// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8697 — String.prototype.trimStart and trimEnd (§22.1.3.34, §22.1.3.33) on the Prepared standalone path. Each
// program is checked against node.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each([
  [
    "one end only, of typed and untyped receivers",
    `function start(s) { return "[" + s.trimStart() + "]"; }
function end(s) { return "[" + s.trimEnd() + "]"; }
var typed = "  ab  ";
var out = start(" \\t a b \\n ") + end(" \\t a b \\n ") + start("") + end("") + start(" \\n ") + end(" \\n ")
  + start("ab") + end("ab") + "[" + typed.trimStart() + "][" + typed.trimEnd() + "]" + start("  xa ".substring(1));`,
  ],
  [
    "every WhiteSpace and LineTerminator code point, and none beside them",
    `var spaces = "\\u0009\\u000A\\u000B\\u000C\\u000D\\u0020\\u00A0\\u1680\\u2000\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF";
function start(s) { return s.trimStart().length; }
function end(s) { return s.trimEnd().length; }
var out = start(spaces) + ":" + end(spaces) + ":" + start(spaces + "x" + spaces) + ":" + end(spaces + "x" + spaces)
  + ":" + start("\\u180E\\u200B") + ":" + end("\\u180E\\u200B");`,
  ],
  [
    "the receiver converts with ToString; undefined and null throw",
    `function te(g) { try { g(); return "none"; } catch (e) { return e instanceof TypeError ? "TE" : "other"; } }
var start = String.prototype.trimStart, end = String.prototype.trimEnd;
var out = te(function () { start.call(undefined); }) + te(function () { end.call(null); })
  + start.call({ toString: function () { return " o "; } }) + "|" + end.call(12) + "|"
  + (String.prototype.trimLeft === start) + (String.prototype.trimRight === end)
  + start.name + end.name + start.length;`,
  ],
])("%s", (_label, body) => agreesWithNode(body, true, runnerOptions(), freshRealmOut), 300_000);
