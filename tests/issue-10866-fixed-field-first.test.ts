// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10866: a read of a fixed field asks for the field before it tests for proxies. Objects without a value there, proxies
// of records and records below a proxy have to answer as before.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction } from "./helpers/wat-functions.js";

const SLOW = 300_000;

// 128 written names and constructors chosen at run time make wide records.
const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const PROGRAM = `"use strict";
(function (o) { ${names} delete o.wide0; })({});
var out = "", log = [];
function put(v) { out += (v === null ? "null" : typeof v === "string" ? JSON.stringify(v) : String(v)) + ";"; }
function Node(kind, next) { this.kind = kind; this.next = next; this.flags = 1; }
function Other(kind) { this.flags = 2; this.kind = kind; }
var makers = [Node, Other];
function make(i, v) { return new (makers[i % 2])(v, null); }
var handler = { get: function (t, k, r) { log.push(typeof k === "symbol" ? "symbol" : k); return k === "kind" ? "trap" : Reflect.get(t, k, r); } };
function kindOf(o) { return o.kind; }
function sum(o) { return [o.kind, o.next, o.flags, o.kind].join("/"); }
function each(f) { for (var i = 0; i < 6; i++) { var o = make(i, i); put(f(o, i)); put(kindOf(o)); put(sum(o)); } put(log.join()); }
`;

const SOURCE = `
each(function (o) { return o.kind; });
each(function (o) { var p = new Proxy(o, handler); return [kindOf(p), sum(p)].join(); });
each(function (o) { Object.setPrototypeOf(o, new Proxy({ next: "above" }, handler)); return sum(o); });
each(function (o) { Object.setPrototypeOf(o, new Proxy({}, handler)); delete o.kind; return [kindOf(o), sum(o)].join(); });
each(function (o) { return sum(Object.create(o)); });
each(function (o) { o.kind = null; return [kindOf(o) === null, sum(o)].join(); });
each(function (o) { o.kind = undefined; return [kindOf(o) === undefined, sum(o)].join(); });
each(function (o) { var n = 0; Object.defineProperty(o, "kind", { get: function () { return "got" + ++n; }, configurable: true }); return [kindOf(o), kindOf(o)].join(); });
each(function (o) { o.kind = { valueOf: function () { log.push("value"); return 3; } }; return o.kind * 2; });
[[1], "text", 5, function () {}, Object.create(null), new Map(), Symbol.iterator, 5n, { kind: "literal" }].forEach(function (o) { put(kindOf(o)); });
[null, undefined].forEach(function (o) { try { kindOf(o); } catch (e) { put(e.name); } });
function walk(o) { var n = 0; while (o) { if (o.kind === 3) n += 100; if (o.flags & 2) n += 10; o = o.next; n++; } return n; }
var chain = null; for (var i = 0; i < 8; i++) chain = new Node(i, chain); chain.next.next = new Proxy(chain.next.next, {}); put(walk(chain));
`;

describe("#10866 the field before the tests", () => {
  it.each([{}, { target: "linear", backend: "linear" }] as const)(
    "answers as node (%o)",
    async (backend) => agreesWithNode(PROGRAM + SOURCE, false, { ...runnerOptions(), ...backend }, freshRealmOut),
    SLOW,
  );

  it(
    "reads the field first, and the slow path does not ask for it again",
    async () => {
      const { wat = "" } = await compileAfterRpc(PROGRAM + SOURCE, { ...runnerOptions(), emitWat: true });
      const called = watCallTargets(wat, watFunction(wat, "walk"));
      const first = called.find((name) => /^__read_fixed_field_\d+_first$/.test(name))!;
      expect(called.indexOf(first)).toBeLessThan(called.findIndex((name) => name.endsWith("is-proxy")));
      expect(called).toContain("__read_wide_key");
      expect(called).not.toContain(first.replace("_first", ""));
    },
    SLOW,
  );
});
