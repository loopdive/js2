// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10809 — the place of a literal key remembers shapes of wide records that lack the key. Every row reads keys that no
// object has, then gives them to an object, a prototype or a new prototype, and is checked against node.
import { describe, expect, it } from "vitest";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

// 128 written names give a strict program receiver layouts, and constructors chosen at run time make wide records.
const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const PROGRAM = `"use strict";
(function (o) { ${names} delete o.wide0; })({});
var out = "";
function put(v) { out += String(v) + ";"; }
function One(id) { this.id = id; this.flags = 1; this.kind = 2; }
function Two(id) { this.id = id; this.name = "two"; this.kind = 3; }
Two.prototype.two = function () { return "two"; };
var makers = [One, Two], all = [];
function make(i) { var o = new (makers[i & 1])(i); if (i % 3 === 0) o.extra = i; if (i % 5 === 0) { o.a = 1; o.b = 2; } return o; }
for (var i = 0; i < 24; i++) all.push(make(i));
function node(o) { return o.node; }
function name(o) { return o.name; }
function each() { for (var k = 0; k < 2; k++) for (var i = 0; i < all.length; i++) { put(node(all[i])); put(name(all[i])); } }
each();
`;

const ROWS: readonly (readonly [string, string])[] = [
  [
    "an object gets the key and loses it",
    `all[3].node = 7; all[4].node = undefined; each(); delete all[3].node; each();`,
  ],
  [
    "a prototype gets the key, as a value and as a getter, and loses it",
    `One.prototype.node = "one"; each(); delete One.prototype.node; each();
Object.defineProperty(Two.prototype, "node", { get: function () { return this.id; }, configurable: true }); each();
Object.defineProperty(Two.prototype, "node", { value: undefined, configurable: true }); each(); delete Two.prototype.node; each();
Object.prototype.node = "top"; each(); delete Object.prototype.node; each();`,
  ],
  [
    "an object or a prototype gets another prototype",
    `Object.setPrototypeOf(all[2], { node: "other" }); each(); Object.setPrototypeOf(all[2], null); each();
Object.setPrototypeOf(One.prototype, { node: "above" }); each(); Object.setPrototypeOf(One.prototype, Object.prototype); each();
Object.setPrototypeOf(Two.prototype, Object.create({ node: "far" })); each();`,
  ],
  [
    "a getter answers undefined and changes the object",
    `Object.defineProperty(One.prototype, "node", { get: function () { this.seen = (this.seen || 0) + 1; return undefined; }, configurable: true });
each(); for (var i = 0; i < all.length; i++) put(all[i].seen); delete One.prototype.node; each();`,
  ],
  [
    "a proxy is a prototype",
    `var log = ""; var proxy = new Proxy({}, { get: function (t, k) { log += String(k); return k === "node" ? "trap" : t[k]; } });
Object.setPrototypeOf(One.prototype, proxy); each(); Object.setPrototypeOf(One.prototype, Object.prototype); each(); put(log);`,
  ],
  [
    "more shapes than a place remembers",
    `for (var i = 0; i < 40; i++) { var o = make(i); for (var j = 0; j < i; j++) o["k" + (j * i) % 37] = j; all.push(o); }
each(); One.prototype.node = 1; each();`,
  ],
];

describe.each(["wasmgc", "linear"] as const)("#10809 absent fields on %s", (backend) => {
  const options = { ...runnerOptions(), ...laneOptions(backend) };
  it.each(ROWS)("%s", async (_, source) => agreesWithNode(PROGRAM + source, false, options, freshRealmOut), 120_000);

  it("the program has wide records", async () => {
    const { wat, errors } = await compileAfterRpc(PROGRAM, { ...options, emitWat: true });
    expect(errors.filter((error) => error.severity !== "warning")).toEqual([]);
    expect(watFunctionNames(wat!)).toContain("__read_wide_key");
  }, 120_000);
});
