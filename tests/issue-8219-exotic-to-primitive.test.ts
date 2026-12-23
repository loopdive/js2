// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it.each([
  "var out='';var o={valueOf:function(){throw 1;}};o[Symbol.toPrimitive]=function(h){out+=String(this===o)+h;return 3};var a=o+2;var b=+o;var c=String(o);out+=String(a)+String(b)+c;",
  "var out='';var o={valueOf:function(){out+='v';return 4;}}; o[Symbol.toPrimitive]=null; var a=+o; o[Symbol.toPrimitive]=void 0;var b=o+1;out+=String(a+b);",
  "var out='';var o={valueOf:function(){throw 1;}};o[Symbol.toPrimitive]=1;try{var x=+o}catch(e){out+=String(e instanceof TypeError)}o[Symbol.toPrimitive]=function(){return {}};try{var y=o+1}catch(e){out+=String(e instanceof TypeError)}",
  "var out='';var p={};p[Symbol.toPrimitive]=function(h){out+=h;return this.answer;};var o=Object.create(p);o.answer=42;var a=+o;out+=String(a);",
  "var out='';var o={};Object.defineProperty(o,Symbol.toPrimitive,{get:function(){out+='g';throw 17;}});try{var a=+o}catch(e){out+=String(e)}",
  "var out='';var o={};Object.defineProperty(o,Symbol.toPrimitive,{get:function(){out+='g';return function(h){out+=h;throw 42;}}});try{var a=o+1}catch(e){out+=String(e)}",
])(
  "preserves GetMethod, Call and the primitive result in %s",
  async (source) => {
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180000,
);
