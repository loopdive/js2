// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7739 — on the Prepared path `RegExp.prototype.source` is a getter-only accessor of the realm's %RegExp.prototype%:
// a realm RegExp answers its matcher's source, which is EscapeRegExpPattern's text for a literal (compile time) and a
// constructed RegExp (run time) alike; %RegExp.prototype% answers "(?:)"; any other receiver throws a TypeError. Each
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
