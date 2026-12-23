// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  `var out = String.raw({raw: 1}) + ":" + String.raw({raw: true});`,
  `var out = String.raw({raw: "abc"}, 1, 2);`,
  `var raw = String.raw;
var t = {raw:["a","b","c","d","e"]};
var out = raw(t,undefined,2,3,4,5) + ":" + String.raw(t,1) + String.fromCharCode(33);`,
  `var log="";
var parts = {get length(){log+="L";return 2}, get 0(){log+="A";return "a"},get 1(){log+="B";return "b"}};
var t = {get raw(){log+="R";return parts}};
var text = String.raw(t,{toString:function(){log+="S";return "!"}});
var out = text + log;`,
  `var count=0;
var t={raw:{length:2,0:"x",get 1(){count++;return "y"}}};
try {String.raw(t,{toString:function(){throw 42}})} catch(e){count+=e}
var out=String(count);`,
])(
  "agrees with Node on raw segment order and substitutions in %s",
  async (source) => {
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180000,
);
