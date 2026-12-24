// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8871 — a closed module types each JavaScript value `eqref`, and a named site tests a record in the arm that casts it.
// The rows send every kind of value through one site, with and without a warm cache, and are checked against node.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunction, watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

// `Seed` has the String object and the three fields in a row that a module needs before it holds compact records.
const PRELUDE = `var out = "";
function Seed(n) { this.label = "new"; this.amount = n; this.done = false; }
if (new Seed(new String("text")).amount.length !== 4) throw "seed";
function put(v) { out += String(v) + ";"; }
function Point(x, y) { this.x = x; this.y = y; }
Point.prototype.kind = "point";
function getX(o) { return o.x; }
function getKind(o) { return o.kind; }
function setX(o, v) { o.x = v; return o.x; }
function attempt(f, o, v) { try { put(f(o, v)); } catch (e) { put(e instanceof TypeError); } }
var point = new Point(1, 2);
function warm() { for (var i = 0; i < 4; i++) { getX(point); getKind(point); setX(point, 1); } }
function each(f) {
  var ordinary = { x: "o", kind: "k" }, fn = function () {}, list = [1];
  fn.x = "f"; list.x = "l";
  var values = [point, 7, 0.5, -0, NaN, true, "text", new String("s"), Symbol.iterator, null, undefined, ordinary, fn, list, point];
  for (var i = 0; i < values.length; i++) attempt(f, values[i], i);
}
`;

const ROWS: readonly (readonly [string, string])[] = [
  ["a cold site reads and writes every kind of value", `each(getX); each(getKind); each(setX); put(point.x);`],
  ["a warm site reads and writes every kind of value", `warm(); each(getX); each(getKind); each(setX); put(point.x);`],
  [
    "a prototype gets the property, an accessor and a setter behind a warm site",
    `warm(); Number.prototype.x = "n"; String.prototype.kind = "s"; each(getX); each(getKind);
Point.prototype.kind = "changed"; put(getKind(point)); delete Point.prototype.kind; put(getKind(point));
Object.defineProperty(point, "x", { get: function () { return "got"; }, set: function (v) { put("set" + v); }, configurable: true });
put(getX(point)); put(setX(point, 3)); delete point.x; put(getX(point)); put(setX(point, 4));`,
  ],
  [
    "a frozen record keeps its value",
    `warm(); Object.freeze(point); put(setX(point, 9)); put(getX(point)); put(getX(new Point("a")));`,
  ],
  [
    "identity of every kind of value, thrown and stored in between",
    `var held = [point, 7, 0.5, "text", null, undefined, true, getX, held];
function thrown(v) { try { throw v; } catch (e) { return e; } }
for (var i = 0; i < held.length; i++) {
  var row = [];
  for (var j = 0; j < held.length; j++) row.push(thrown(held[i]) === held[j] ? 1 : 0);
  put(row.join(""));
}
put(1073741824 === thrown(1073741823) + 1); put(thrown("te" + "xt") === held[3]);`,
  ],
];

async function wat(source: string): Promise<string> {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  return result.wat!;
}

describe("#8871 comparable carriers and record tests", () => {
  it.each(ROWS)(
    "%s",
    async (_, source) => {
      await agreesWithNode(PRELUDE + source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it(
    "no value of a closed module is typed anyref",
    async () => {
      const text = await wat(PRELUDE);
      expect(text).toContain("eqref");
      expect(text).not.toContain("anyref");
    },
    SLOW,
  );

  it(
    "a named site compares its key without a cast",
    async () => {
      const text = await wat(PRELUDE);
      const name = watFunctionNames(text).find((candidate) => /\bgetX\b/.test(candidate))!;
      const site = watFunction(text, name);
      const compared = site.slice(0, site.indexOf("ref.eq"));
      expect(compared).toContain("ref.test");
      // The one cast is that of the record in the arm of its test, not one of the key.
      expect(compared.match(/ref\.cast/g)).toHaveLength(1);
      expect(compared).not.toContain("i32.eqz");
    },
    SLOW,
  );
});
