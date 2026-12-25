// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9164) String.prototype.normalize of a value without a type, for texts that the form leaves alone, against Node.
import { describe, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

const agrees = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);

describe("#9164 String.prototype.normalize agrees with Node", () => {
  it.each([
    [
      "each form up to its last unchanged code unit, and the empty text",
      `function n(s, f) { return s.normalize(f) === s; }
var out = [n("", "NFD"), n("path/to\\u009f", "NFKC"), n("a\\u009f", "NFKD"), n("\\u00a0\\u00bf", "NFD"), n("\\u00e9\\u02ff", "NFC")].join();`,
    ],
    [
      "the default form, through a value, on a number and with a form to convert",
      `var f = "".normalize;
function n(s, x) { return s.normalize(x); }
var out = [f.call(12), n("ab"), n("cd", undefined), n("ef", { toString: function () { return "NFKD"; } }), f.name, f.length].join("|");`,
    ],
    [
      "the errors, and the text converted before the form",
      `var log = "", f = "".normalize;
function v(n, x) { return { toString: function () { log += n; return x; } }; }
function name(s, x) { try { return f.call(s, x); } catch (e) { return e.name; } }
var out = [name("a", "nfc"), name("a", null), name("a", Symbol()), name(null, "NFC"), name(undefined), name(v("s", "ab"), v("f", "NFC")),
  name("\\u00e9", "x"), log].join("|");`,
    ],
  ])("%s", (_name, body) => agrees(body));

  it("stops at a text that the form may change", () =>
    abortsAtRunTime(
      `function n(s) { return s.normalize("NFD"); }
var out = n("\\u00e9");`,
      runnerOptions(),
      "normalize of a text the form may change: the realm has no tables",
    ));
});
