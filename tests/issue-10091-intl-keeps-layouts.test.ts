// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watFunctionNames } from "./helpers/wat-functions.js";

const SLOW = 300_000;
// 128 written names of an object that is no struct and constructors chosen at run time give wide records (#9448).
const names = Array.from({ length: 128 }, (_, i) => `o.wide${i} = ${i};`).join(" ");
const PROGRAM = `"use strict";
(function (o) { ${names} delete o.wide0; })({});
var out = "";
function put(v) { out += String(v) + ";"; }
function Node(kind, pos) { this.kind = kind; this.pos = pos; this.parent = undefined; }
function Token(kind, pos) { this.pos = pos; this.kind = kind; }
var makers = { node: function () { return Node; }, token: function () { return Token; } };
function make(which, kind, pos) { return new (makers[which]())(kind, pos); }
var n = make("node", 1, 2), t = make("token", 6, 7); n.parent = t; put(n.kind + n.parent.pos);
put(["b", "a", "C"].sort(new Intl.Collator("en", { usage: "sort", numeric: true }).compare).join());
`;
const compiled = async (source: string) => {
  const result = await compileAfterRpc(source, { ...runnerOptions(), emitWat: true });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  return watFunctionNames(result.wat!);
};

describe("#10091 a program that uses Intl keeps the layouts of its objects", () => {
  it("answers as Node", () => agreesWithNode(PROGRAM, false, runnerOptions(), freshRealmOut), SLOW);
  it(
    "makes an object of Intl whose prototype is a function",
    () =>
      agreesWithNode(
        `var out = ""; function F() {} Object.defineProperty(F, "prototype", { value: function g(x, y) {} });
var made = Reflect.construct(Intl.Locale, ["en"], F); out += made.length + typeof made.call;`,
        false,
        runnerOptions(),
        freshRealmOut,
      ),
    SLOW,
  );
  it(
    "holds wide records and no proxies",
    async () => {
      const functions = await compiled(PROGRAM);
      expect(functions).toContain("__create_wide_record");
      expect(functions.filter((name) => name.includes("is-proxy"))).toEqual([]);
    },
    SLOW,
  );
  it(
    "holds the proxy carrier where the program itself makes a function a prototype",
    async () => {
      const functions = await compiled(`${PROGRAM}put(typeof Object.create(function () {}).call);`);
      expect(functions.some((name) => name.includes("is-proxy"))).toBe(true);
    },
    SLOW,
  );
});
