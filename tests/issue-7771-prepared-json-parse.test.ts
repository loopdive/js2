// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("parses dynamic text into the realm's own arrays, properties and primitives", async () => {
  await agreesWithNode(
    `
var parse = JSON.parse;
var rows = parse('[1,{"data":[true,null],"a":0,"a":9,"__proto__":2}]');
var own = Object.getOwnPropertyDescriptor(rows[1], "__proto__");
var out = String(rows.length === 2 && rows[0] === 1 && rows[1].data[0] === true
  && rows[1].data[1] === null && rows[1].a === 9 && own.value === 2
  && own.enumerable && own.configurable && own.writable);
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("uses String conversion, the realm's SyntaxError, and the callable read from the receiver", async () => {
  await agreesWithNode(
    `
var ns = JSON, parse = ns.parse, converted = 0;
var input = {toString: function () { converted++; return "1e-7"; }};
var n = parse(input, {});
var syntax = false;
try { parse("[1,]"); } catch (e) { syntax = e instanceof SyntaxError; }
ns.parse = function (s) { return s; };
var out = String(n === 1e-7 && converted === 1 && syntax && ns.parse("bad") === "bad"
  && parse("5e-324") === 5e-324 && parse("1.7976931348623157e308") === 1.7976931348623157e308);
`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
