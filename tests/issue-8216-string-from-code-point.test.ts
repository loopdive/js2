// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  `var f = String.fromCodePoint;
var s = f(-0,0xd800,0xffff,0x10000,0x10ffff);
var out = String(s.length === 7 && s.charCodeAt(0) === 0 && s.charCodeAt(1) === 0xd800 &&
  s.charCodeAt(2) === 0xffff && s.charCodeAt(3) === 0xd800 && s.charCodeAt(4) === 0xdc00 &&
  s.charCodeAt(5) === 0xdbff && s.charCodeAt(6) === 0xdfff);`,
  `var trace = "";
var bad = {valueOf:function(){trace+="a";return 1.5}};
var last = {valueOf:function(){trace+="b";return 65}};
try {String.fromCodePoint(bad,last)} catch(e){trace+=e.name}
var out=trace;`,
  `var out=String.fromCodePoint(65,0x1f642,66) + String.fromCharCode(33) + String.raw({raw:["a","b"]},2);`,
])(
  "matches Node for UTF-16 boundaries and abrupt conversion in %s",
  async (source) => {
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180000,
);
