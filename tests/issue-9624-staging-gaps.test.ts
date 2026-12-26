// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9624, #8887) General gaps that the staging tests of test262 showed: each program ended at a run-time abort or was
// refused, and agrees with node now.
import { afterAll, describe, it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

afterAll(yieldToRpc);

const agrees = (source: string) => agreesWithNode(source, true, runnerOptions(), freshRealmOut);

describe("#9624 general gaps of the staging tests", { timeout: 240_000 }, () => {
  it("BigInt(v) of an integral number of any size is exact", () =>
    agrees(`
      var out = "";
      [2 ** 62, 2 ** 63, -(2 ** 63), -(2 ** 63) - 2048, 1e19, 2 ** 64, 2 ** 64 + 4096, 2 ** 95, 2 ** 96 + 2 ** 60, 1e100,
        -Number.MAX_VALUE, -0].forEach(function (x) {
        var big = BigInt(x);
        out += big + "," + (big == x) + (Number(big) === x) + "|";
      });
      out += BigInt(2 ** 64) === 18446744073709551616n;
      out += BigInt(2 ** 63) - 1n;`));

  it("instanceof a function bound more than once asks the last target, or a method on the way", () =>
    agrees(`
      function F() {}
      class H { static [Symbol.hasInstance](v) { return v === 3; } }
      var o = new F(), once = F.bind(), twice = once.bind(1, 2), thrice = twice.bind();
      var out = [o instanceof once, o instanceof twice, o instanceof thrice, {} instanceof thrice, 1 instanceof twice,
        3 instanceof H.bind().bind(), 4 instanceof H.bind().bind()].join();
      Object.defineProperty(twice, Symbol.hasInstance, { value: function (v) { return v === "x" && this === twice; } });
      var own = Function.prototype[Symbol.hasInstance];
      out += ["x" instanceof thrice, o instanceof thrice, o instanceof once, own.call(once.bind(), o),
        own.call(thrice, "x"), own.call(twice, o), own.call({}, o)].join();`));

  it("instanceof reads the @@hasInstance of a bound function once", () =>
    agrees(`
      function F() {}
      var reads = 0, bound = F.bind();
      Object.defineProperty(bound, Symbol.hasInstance, { get() { reads++; return reads === 1 ? () => 1 : () => 0; } });
      var out = [new F() instanceof bound, reads].join();`));

  it("instanceof a function bound more than once in a program without Symbol", () =>
    agrees(
      `function F() {} var B = F.bind().bind().bind(); var out = [new F() instanceof B, {} instanceof B].join();`,
    ));

  it("the RegExp methods read a proxy, as the receiver and as the answer of exec, through its traps", () =>
    agrees(`
var log=[];
function P(o,n){return new Proxy(o,{get(t,k,r){log.push(n+"."+String(k));return Reflect.get(t,k,r===undefined?t:t)},set(t,k,v,r){log.push(n+"="+String(k)+":"+v);return Reflect.set(t,k,v)}})}
var rows=[];
function run(f){log=[];var r;try{r=JSON.stringify(f())}catch(e){r=e.name}rows.push(r+" "+log.join())}
function mk(ans,g){var i=0;return P({flags:g||"",lastIndex:2,exec:function(s){return ans[i++]||null}},"R")}
var m=function(a,x){return P(Object.assign(a,x),"M")};
var RP=RegExp.prototype;
run(()=>RP[Symbol.search].call(mk([m(["b"],{index:4})]),"ab"));
run(()=>RP[Symbol.match].call(mk([m(["b"],{index:1})]),"ab")[0]);
run(()=>RP[Symbol.match].call(mk([m(["b"],{index:1}),m([""],{index:1})],"g"),"abcd"));
run(()=>RP[Symbol.replace].call(mk([m(["b","x"],{index:1,length:2,groups:undefined})]),"abc","[$1$&]"));
run(()=>RP[Symbol.replace].call(mk([m(["b","x"],{index:1,groups:{q:"Q"}}),m(["c"],{index:2})],"g"),"abcd",function(){return arguments.length}));
run(()=>RP.test.call(mk([m(["b"],{})]),"x"));
run(()=>RP.test.call(mk([]),"x"));
run(()=>RP.toString.call(P({source:"a",flags:"b"},"T")));
run(()=>RP.exec.call(P(/a/,"X"),"a"));
run(()=>RP.toString.call(P(/a/g,"X")));
class S{static get [Symbol.species](){return function(r,f){var c=/b(.)/y;var q=P({lastIndex:0,exec(s){c.lastIndex=q.lastIndex;var z=c.exec(s);q.lastIndex=c.lastIndex;return z&&m(z,{})}},"C");return q}}}
var re=/b(.)/;re.constructor=S;
run(()=>re[Symbol.split]("abcabd"));
re=/b(.)/g;re.constructor=S;
run(()=>[...re[Symbol.matchAll]("bcbd")].map(x=>x[1]));
var t=/b/g,left=1;t.exec=function(){return left--?new Proxy(["m"],{}):null};
run(()=>t[Symbol.match]("ab"));
var s=/b/;s.exec=function(){return new Proxy(["b"],{get:function(o,k){return k==="index"?1:o[k]}})};
run(()=>["ab".replace(s,"c"),"ab".search(s),s.test("q")]);
var out = rows.join("|");`));

  it("split and matchAll copy a proxy of a RegExp by its source and flags", () =>
    agrees(`
      var p = new Proxy(/b/g, { get: (t, k) => Reflect.get(t, k, t) });
      var out = [RegExp.prototype[Symbol.split].call(p, "abcb").join("-"),
        [...RegExp.prototype[Symbol.matchAll].call(p, "abcb")].length].join();`));

  it("a String method reads @@split of a proxy, and $<name> a proxy of the groups", () =>
    agrees(`
      var p = new Proxy(/b/g, { get: (t, k) => Reflect.get(t, k, t) });
      var out = "abcb".split(p).join("-");
      try { "abc".startsWith(p); } catch (e) { out += e.constructor.name; }
      var re = /b/;
      re.exec = () => ({ 0: "b", index: 1, length: 1, groups: new Proxy({ q: "Q" }, {}) });
      out += RegExp.prototype[Symbol.replace].call(re, "abc", "[$<q>]");`));

  it("new of a built-in over a list of arguments", () =>
    agrees(`
      function make(C, ...args) { return new C(...args); }
      function array(...args) { return new Array(...args); }
      var pairs = [[[1, 2]]], day = [2020, 0, 5];
      var out = [array(1, 2, 3), array(4).length, array().length, new Date(...day).getDate(), new Map(...pairs).get(1),
        make(Set, [1, 2, 2]).size, make(Error, "q").message, make(Date, 0).getTime(), make(Array, 3).length,
        make(Object).constructor === Object, new String(...["x"]).length].join("|");`));

  it("apply and spread pass more than 10,000 arguments, and apply throws a RangeError past the engine's limit", () =>
    agrees(`
      var codes = [];
      for (var i = 0; i < 40000; i++) codes.push(97);
      function count() { return arguments.length; }
      var out = [String.fromCharCode.apply(null, codes).length, Math.max(...codes), count(...codes),
        String.fromCodePoint(...codes).length].join();
      try { Math.max.apply(null, { length: 1e9 }); } catch (e) { out += e.name; }`));

  it("a derived constructor returns a proxy", () =>
    agrees(`
      class A extends Array { constructor() { return new Proxy({}, { get: function (t, k) { return "got " + k; } }); } }
      class B extends A {}
      var out = new A().x + new B().y;`));

  it("delete of an optional chain", () =>
    agrees(`
      var o = { a: 1, b: { c: 2 } }, none, runs = 0, frozen = Object.freeze({ q: 1 });
      function key() { runs++; return "a"; }
      function remove(v) { return delete v?.a; }
      var out = [remove(null), remove(o), o.a, delete o?.b.c, JSON.stringify(o), delete none?.[key()], runs,
        delete o?.[key()], runs, delete none?.a.b.c, delete none?.(), delete frozen?.z].join();
      try { (function () { "use strict"; delete frozen?.q; })(); } catch (e) { out += e.name; }`));
});
