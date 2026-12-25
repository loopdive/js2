// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9362) What the realm holds takes no compact records from the program's own constructors: not the TypedArrays, whose
 * realm looks at the prototype of every new object, and not a realm library, whose constructors the program never named.
 */
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;

// The key that the file does not spell keeps the constructors out of the structs of proven objects (#8948).
const CLASSES = `var out = "";
function put(v) { out += String(v) + ";"; }
function A(x, y) { this.x = x; this.y = y; }
A.prototype.sum = function () { return this.x + this.y; };
function B(x, y, z) { A.call(this, x, y); this.z = z; }
function Link() {}
Link.prototype = A.prototype;
B.prototype = new Link();
function x(o) { return o.x; }
function setX(o, v) { o.x = v; return o.x; }
function sum(o) { return typeof o.sum === "function" ? o.sum() : "none"; }
var unspelled = ["ex", "tra"].join("");
function mark(o) { o[unspelled] = 1; return o; }
put(mark(new A(5, 6)).extra); put(mark(new B(5, 6, 7)).extra);
for (var i = 0; i < 3; i++) { put(sum(new A(i, 2))); put(sum(new B(i, 3, 4))); }
`;
const ELEMENTS = `var numbers = new Int32Array([4, 5, 6]);\n`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "records and typed arrays at one site",
    `put(x(numbers)); put(setX(numbers, 7)); put(x(new A(1, 2))); put(sum(numbers));`,
  ],
  [
    "element keys on records, on typed arrays and on both at one site",
    `function at(o, k) { return o[k]; }
function store(o, k, v) { o[k] = v; return o[k]; }
var each = [new A(1, 2), numbers, new B(3, 4, 5), numbers];
var keys = [0, "1", 2, 3, "-0", "1.5", "x", "length"];
for (var i = 0; i < each.length; i++) for (var j = 0; j < keys.length; j++) put(at(each[i], keys[j]));
for (var i = 0; i < each.length; i++) for (var j = 0; j < 7; j++) put(store(each[i], keys[j], 40 + j));
put(Object.keys(each[0]).join()); put(Array.prototype.join.call(numbers));`,
  ],
  [
    "objects without a table entry of their own beside a typed array",
    `function Empty() {} function N(k) { this.k = k; } N.prototype = Object.create(null);
put(typeof new Empty().x); put(new N(3).k); put(typeof new N(3).sum); put("0" in new N(1)); put("0" in numbers);
A.prototype = null; put(x(new A(8, 9))); put(sum(new A(8, 9)));`,
  ],
];

const namesOf = async (source: string): Promise<readonly string[]> => {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter(({ severity }) => severity !== "warning")).toEqual([]);
  return watFunctionNames(result.wat!);
};
// A prototype of 128 keys gives the module receiver layouts. Strict constructors of three fields still make records then,
// and a site that calls one makes the record in place.
const LAYOUTS = `"use strict";
function Wide() {}
(function (o) { ${Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ")} })(Wide.prototype);
function Node(a, b, c) { this.a = a; this.b = b; this.c = c; }
Node.prototype.sum = function () { return this.a + this.b + this.c; };
var unspelled = ["ex", "tra"].join("");
function mark(o) { o[unspelled] = 1; return o; }
function make(i) { return new Node(i, 2, 3); }
var out = mark(new Wide()).wide5 + mark(make(1)).extra + "|";
for (var i = 0; i < 3; i++) out += make(i).sum() + make(i).b + "|";
`;
const RECORDS = ["__create_compact_record", "__fill_property_site"];

describe("#9362 compact records beside what the realm holds", () => {
  it.each(ROWS)(
    "%s",
    (_, source) => agreesWithNode(CLASSES + ELEMENTS + source, true, runnerOptions(), freshRealmOut),
    SLOW,
  );

  it(
    "strict constructors in a program with receiver layouts and typed arrays",
    async () => {
      const source = `${LAYOUTS}${ELEMENTS}out += numbers[1] + String(make(4)[1]) + new Node(numbers[0], 1, 1).sum();`;
      expect(await namesOf(source)).toContain(RECORDS[0]);
      await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
    },
    SLOW,
  );

  it.each([
    ["typed arrays", ELEMENTS],
    ["the timers, in code that never runs", `if (out === "never") setTimeout(function () {}, 1);`],
  ])(
    "a program has records beside %s",
    async (_, source) => expect(await namesOf(CLASSES + source)).toEqual(expect.arrayContaining(RECORDS)),
    SLOW,
  );

  it.each([
    ["with site caches", `${CLASSES}${ELEMENTS}A.prototype = numbers; put(new A(1, 2)[0]);`],
    ["with receiver layouts", `${LAYOUTS}${ELEMENTS}Node.prototype = numbers; out += make(1)[0];`],
  ])(
    "a constructor whose prototype is a typed array still ends at the named abort %s",
    async (_, source) => {
      const frame = await abortsAtRunTime(source, runnerOptions(), undefined, freshRealmOut);
      expect(frame).toContain("typed-array-internal-method-the-realm-does-not-model");
    },
    SLOW,
  );
});
