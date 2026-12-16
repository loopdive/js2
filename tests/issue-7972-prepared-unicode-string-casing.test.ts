// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import {
  agreesWithNode,
  freshRealmOut,
  abortsAtRunTime,
  refusal,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

it("maps supplementary letters, expansions, lone surrogates and contextual final sigma", async () => {
  const script = `
var lower = String.prototype.toLowerCase;
var upper = String.prototype.toUpperCase;
var lc = String.prototype.toLocaleLowerCase;
var uc = String.prototype.toLocaleUpperCase;
var left = "x" + "𐐨";
var word = left + "ßİﬃ";
var out = upper.call(word) + "|" + lower.call("ΟΣ") + "|" + lc.call("ΟΣ'Α", undefined) +
  "|" + uc.call("𐐨ß") + "|" + lower.call("𐐀Σ'") + "|" + upper.call("\\ud800a\\udfff") +
  "|" + lower.call("԰Σ") + "|" + upper.call(new String("straße"));
`;
  await agreesWithNode(script, true, runnerOptions(), freshRealmOut);
}, 300_000);

it("uses the actual method and converts a borrowed receiver after argument evaluation", async () => {
  const script = `
var trace = "";
var lower = String.prototype.toLowerCase;
var recv = { toString: function () { trace += "r"; return "AbC"; } };
function arg() { trace += "a"; return 1; }
var first = lower.call(recv, arg());
var failed = "";
try { (12).toLowerCase(); } catch(e) { failed = e.name; }
String.prototype.toLowerCase = function () { return this.length; };
var rejected = ""; try { lower.call(null); } catch (e) { rejected = e.name; }
var refusalOrder = ""; var receiver = { toString: function() { throw 7; } };
try { String.prototype.toLocaleUpperCase.call(receiver, "tr"); } catch (e) { refusalOrder += e; }
var out = refusalOrder + "|" + first + "|" + trace + "|" + failed + "|" + "xxxx".toLowerCase() + "|" + rejected;
`;
  await agreesWithNode(script, true, runnerOptions(), freshRealmOut);
}, 300_000);

it("reports the explicit locale boundary after receiver coercion", async () => {
  const reason = "explicit locales require locale-specific String case mapping";
  for (const script of [
    'var f = String.prototype.toLocaleUpperCase; var out = f.call("i", "tr");',
    'var locales = { length: 1, get 0() { return "tr"; } }; var out = String.prototype.toLocaleUpperCase.call("i", locales);',
    'var f = String.prototype.toLocaleLowerCase; try { f.call("A", ["bad_tag"]); } catch (e) { if (e.name !== "RangeError") throw e; }',
  ]) {
    await abortsAtRunTime(script, runnerOptions(), reason);
  }
}, 300_000);

it("retains the primitive call boundary for explicit locale data", async () => {
  for (const locale of ['"tr"', '["bad_tag"]', '{length:1,get 0(){return "tr";}}']) {
    expect(await refusal('var out="i".toLocaleUpperCase(' + locale + ");", runnerOptions())).toContain(
      "method call .toLocaleUpperCase",
    );
  }
}, 300_000);
