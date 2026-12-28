// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { countEntries } from "../scripts/wasm-census/count.mjs";
import { laneOptions } from "./helpers/backend-parity.js";
import {
  agreesWithNode,
  compileDeferredModule,
  freshRealmOut,
  runnerOptions,
} from "./helpers/prepared-node-agreement.js";

const body = `
var out = "", match = RegExp.prototype[Symbol.match];
function check(r, text) {
  try {
    var m = match.call(r, text);
    out += (m === null ? "-" : m.length + ":" + m[0] + ":" + m.index) + ";";
  } catch (e) { out += e.name + ";"; }
}
var sticky = /a/y;
sticky.lastIndex = 1;
check(sticky, "ba");
out += sticky.lastIndex;
check(sticky, "ba");
out += sticky.lastIndex;
check(Object.freeze(/a/y), "a");
check(Object.freeze(/a/g), "a");
var global = /a/g;
global.lastIndex = { valueOf: function () { throw new RangeError(); } };
check(global, "aba");
out += global.lastIndex;
check(/(?:)/gu, "😀");
check(/(?:)/gv, "😀");
var unicode = /(?:)/g;
Object.defineProperty(unicode, "unicode", { get: function () { out += "unicode"; return true; } });
check(unicode, "😀");
check(RegExp.prototype, "a");
check(Object.create(/a/), "a");
var r = /x/;
check(r, { toString: function () { out += "subject"; r.compile("a", "g"); return "aba"; } });
r.compile("x");
r.lastIndex = { valueOf: function () { out += "index"; r.compile("b", "g"); return 0; } };
check(r, "bb");
out += r.lastIndex;
var own = /x/g;
Object.defineProperty(own, "flags", { get: function () {
  out += "flags";
  own.exec = function (s) { out += "exec"; return [s]; };
  return { toString: function () { out += "string"; return ""; } };
} });
var result = "ok".match(own);
out += result[0];
var other = Object.create(RegExp.prototype);
Object.defineProperty(other, "flags", { get: function () { out += "proto"; throw new RangeError(); } });
var changed = /a/g;
Object.setPrototypeOf(changed, other);
check(changed, "a");
class Derived extends RegExp {
  get dotAll() { out += "derived"; return true; }
  get unicodeSets() { out += "sets"; return true; }
}
check(new Derived("(?:)", "g"), "😀");
var borrowed = new Proxy({ flags: "", exec: function (s) { return [s]; } }, {
  get: function (t, key) { out += key; return t[key]; },
  getPrototypeOf: function () { throw new RangeError(); }
});
check(borrowed, "p");
Object.defineProperty(RegExp.prototype, "global", { get: function () { out += "global"; return false; } });
check(/a/, "aa");
check(/a/g, "aa");
RegExp.prototype.exec = function (s) { out += "changed"; return [s]; };
check(/x/, "aa");
`;

function protocolCounts(binary: Uint8Array, run: string, expected: number) {
  const entries = countEntries(binary, { init: undefined, run, expect: expected, optimized: false });
  const count = (name: string) => entries.find((f: { name: string }) => f.name === name)?.entries;
  // The flags protocol can search for one code unit with either helper.
  const general = count("native-realm:source-objects:js.object.string-index-of");
  const unit = count("native-realm:source-objects:js.object.string-index-of-unit");
  return {
    method: count("native-realm:source-objects:js.object.own-regexp-method"),
    global: count("__realm_regexp_global"),
    flags: count("__realm_regexp_flags"),
    searches: general === undefined && unit === undefined ? undefined : (general ?? 0) + (unit ?? 0),
    exec: count("__realm_regexp_exec"),
  };
}

describe("#10399 flags in RegExp.prototype[Symbol.match]", () => {
  for (const backend of ["wasmgc", "linear"] as const) {
    it(`observes the protocol and conversions in order on ${backend}`, async () => {
      await agreesWithNode(body, true, { ...runnerOptions(), ...laneOptions(backend) }, freshRealmOut);
    }, 300_000);
  }

  it("skips flags only for a single match when the source uses only String.prototype.match", async () => {
    const { binary } = await compileDeferredModule(
      `
      export function one(): number { return "ba".match(/a/).index; }
      export function all(): number { return "😀".match(/(?:)/gu).length; }
    `,
      { deferTopLevelInit: false },
    );
    expect(protocolCounts(binary, "one", 1)).toEqual({ method: 1, global: 1, flags: 0, searches: 0, exec: 1 });
    // The global loop searches only for u and v, then advances across both UTF-16 units.
    expect(protocolCounts(binary, "all", 2)).toEqual({ method: 1, global: 1, flags: 1, searches: 2, exec: 3 });
  }, 300_000);

  it("observes a shadowed flag and preserves lastIndex conversion after deciding to execute once", async () => {
    const { binary } = await compileDeferredModule(
      `
      export function shadow(): number {
        const r = /a/g;
        let calls = 0;
        Object.defineProperty(r, "global", { get() { calls++; return false; } });
        const m = r[Symbol.match]("aa");
        return calls * 10 + m.length;
      }
      export function convert(): number {
        const r = /x/;
        let calls = 0;
        r.lastIndex = { valueOf() { calls++; r.compile("b", "g"); return 0; } };
        const m = r[Symbol.match]("bb");
        return m.index + calls;
      }
    `,
      { deferTopLevelInit: false },
    );
    expect(protocolCounts(binary, "shadow", 11)).toEqual({ method: 1, global: 0, flags: 1, searches: 1, exec: 1 });
    expect(protocolCounts(binary, "convert", 1)).toEqual({ method: 1, global: 1, flags: 0, searches: 0, exec: 1 });
  }, 300_000);
});
