// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#8533) `**` and `**=` on operands of any type take the same route as `*`: ToNumeric of the left, then of the right.
import { it } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

const SHOW = 'var out="";function add(v){out+=(Object.is(v,-0)?"-0":String(v))+";";}function id(v){return v;}';

it.each([
  [
    "operands of every primitive type",
    'add(id(2)**3);add(2**id(3));add(id("3")**"2");add(id(true)**id(null));add(id(undefined)**0);add(undefined**id(1));' +
      'add(null**2);add(true**true);add("2"**3);add(2**"x");add(id(-0)**3);add(id(1)**Infinity);add(id(-1)**-Infinity);' +
      "add((-id(2))**2);add(id(2)**id(3)**id(2));",
  ],
  [
    "conversions in order, after both operands",
    'var log="";function o(n,v){return {valueOf:function(){log+=n;return v;}};}' +
      'function g(n,v){log+="("+n+")";return o(n,v);}add(g("a",2)**g("b",5));add(log);' +
      'log="";try{(function(){log+="l";return {valueOf:function(){throw new TypeError("x");}};}())**(log+="r",o("n",1));}' +
      "catch(e){add(e instanceof TypeError);}add(log);add(new Number(3)**new Number(2));add(({})**2);add([4]**.5);",
  ],
  [
    "a Symbol operand on either side",
    "function threw(f){try{f();return false;}catch(e){return e instanceof TypeError;}}" +
      "add(threw(function(){id(Symbol())**1;}));add(threw(function(){1**id(Symbol());}));",
  ],
  [
    "every target of `**=`",
    'var s="3";s**=2;add(s);var o={p:"2","q r":3};o.p**=3;add(o.p);o["q r"]**=id("2");add(o["q r"]);' +
      "var a=[id(2),5];a[0]**=4;add(a[0]);function f(p,q){arguments[1];p**=q;return p;}add(f(3,4));" +
      "function c(){var x=id(2);(function(){x**=5;}());return x;}add(c());var r=id(2);add(r**=r**=2);add(r);" +
      "var b=id(2);b**=true;add(b);b**=void 0;add(b);var n=2;n**=n;add(n);",
  ],
])(
  "computes `**` as node with %s",
  async (_, source) => {
    await agreesWithNode(SHOW + source, true, runnerOptions());
  },
  240_000,
);
