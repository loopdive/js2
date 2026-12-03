// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7739 — on the Prepared path %RegExp.prototype%'s getter-only accessors are the realm's: `source` answers a realm
// RegExp's matcher source, which is EscapeRegExpPattern's text for a literal (compile time) and a constructed RegExp
// (run time) alike, and "(?:)" for %RegExp.prototype%; each flag getter answers its flag's bit, and `undefined` for
// %RegExp.prototype%; `flags` reads the eight flag getters through [[Get]]; any other receiver throws a TypeError. Each
// compile takes seconds to tens of seconds, so the sub-checks are batched.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, throwsAsNode } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 180_000;

it(
  "acorn's lineBreakG and constructed sources agree with node",
  async () =>
    agreesWithNode(`var lineBreak = /\\r\\n?|\\n|\\u2028|\\u2029/;
var lineBreakG = new RegExp(lineBreak.source, "g");
var out = lineBreakG.source + "|" + lineBreakG.test("a\\nb") + lineBreakG.lastIndex;
var m = lineBreakG.exec("xx\\r\\nyy");
out += "|" + (m && m.index) + "," + lineBreakG.lastIndex;
out += "|" + new RegExp("a/b").source + "|" + new RegExp("").source + "|" + new RegExp("\\n").source;
out += "|" + new RegExp("[/]\\\\/\\u2028\\\\\\r").source + "|" + new RegExp(new RegExp("a/b").source).source;`),
  SLOW,
);

it(
  "a literal's source, the prototype's, another receiver's TypeError and an own source agree with node",
  async () =>
    agreesWithNode(`var out = /a\\/b/.source + "|" + /[/]x/.source + "|" + (RegExp.prototype.source === "(?:)");
var t;
try { t = Object.create(/a/).source; } catch (e) { t = e instanceof TypeError ? "TE" : "other"; }
out += "|" + t;
var r = /z/g;
var w = (function () { "use strict"; try { r.source = "x"; return "no"; } catch (e) { return e instanceof TypeError; } })();
out += "|" + w + r.source + Object.prototype.hasOwnProperty.call(r, "source");
Object.defineProperty(r, "source", { value: "own" });
out += "|" + r.source + /z/.source;`),
  SLOW,
);

it(
  "without a RegExp object, %RegExp.prototype% answers its own source and another receiver throws",
  async () => {
    await agreesWithNode(`var out = RegExp.prototype.source;
try { out += Object.create(RegExp.prototype).source; } catch (e) { out += e instanceof TypeError; }`);
    await throwsAsNode(`Object.create(/a/).source;`);
  },
  SLOW,
);

it(
  "every flag getter, flags and lastIndex agree with node, on realm RegExps and the prototype",
  async () =>
    agreesWithNode(`var r = /a/g;
var out = r.flags + "|" + r.global + "|" + (r.flags !== "g" || r.global !== true) + r.lastIndex;
var v = "unicodeSets"; // a computed key: the type check's lib predates \`unicodeSets\`
var all = new RegExp("a", "dgimsuy");
out += "|" + all.flags + all.hasIndices + all.global + all.ignoreCase + all.multiline + all.dotAll + all.unicode;
out += all[v] + all.sticky;
var none = /b/;
out += "|" + none.flags + none.hasIndices + none.global + none.ignoreCase + none.multiline + none.dotAll + none.unicode;
out += none[v] + none.sticky;
out += "|" + RegExp.prototype.flags + RegExp.prototype.global + RegExp.prototype.sticky + RegExp.prototype.hasIndices;
var t;
try { t = Object.create(/a/).global; } catch (e) { t = e instanceof TypeError; }
out += "|" + t;`),
  SLOW,
);

it(
  "flags reads the flag getters through [[Get]], and acorn's lineBreak source agrees with node",
  async () =>
    agreesWithNode(`var r = /a/gi;
Object.defineProperty(r, "global", { value: 0 });
Object.defineProperty(r, "sticky", { get: function () { return "yes"; } });
var out = r.flags;
var t;
try { t = Object.create(/a/g).flags; } catch (e) { t = e instanceof TypeError; }
out += "|" + t;
var lineBreak = /\\r\\n?|\\n|\\u2028|\\u2029/;
out += "|" + lineBreak.source.length + new RegExp(lineBreak.source, "g").flags;`),
  SLOW,
);
