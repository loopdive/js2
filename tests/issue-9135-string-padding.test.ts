// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9135 — `padStart` and `padEnd` on the Prepared path. The program logs answers, which node's answers in a fresh realm
// check.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("pads as node does", async () => {
  const program = String.raw`var out = "", order = "";
function log(...parts) { for (var i = 0; i < parts.length; i++) out += String(parts[i]) + (i + 1 < parts.length ? " " : "\n"); }
function attempt(f) { try { log(f()); } catch (e) { log(e.name); } }
log("abc".padStart(10, "12"), "abc".padEnd(8, "xyz"), "abc".padStart(3.9, "z") + "|", "abc".padStart(6) + "|");
log("a".padEnd(5, ""), "a".padStart(NaN, "x"), "a".padStart(), "abc".padEnd(-1, "x"), "a".padEnd(4, undefined) + "|");
log("a".padStart(6, "\ud83d\ude00"), "a".padEnd(4, null), "a".padStart("3", 7), "".padStart(3, "ab"));
attempt(() => "a".padStart(Infinity, "x"));
attempt(() => "a".padEnd(Infinity, ""));
attempt(() => String.prototype.padStart.call(null, 3));
attempt(() => String.prototype.padEnd.call(12, 4, "0"));
attempt(() => "a".padStart(Symbol()));
var spy = (name, value) => ({ toString() { order += name; return value; }, valueOf() { order += name + "#"; return value; } });
log(String.prototype.padStart.call(spy("r", "ab"), spy("n", 4), spy("f", "-")), order);
order = "";
log("abcd".padStart(2, spy("f", "-")), order + "|");
var pad = "".padEnd;
log(pad.call("x", 3, "y"), pad.name, pad.length, String.prototype.padStart.length);
String.prototype.repeat = function () { throw new Error("read"); };
log("7".padStart(3, "0"));`;
  await agreesWithNode(program, true, runnerOptions(), freshRealmOut);
}, 600_000);
