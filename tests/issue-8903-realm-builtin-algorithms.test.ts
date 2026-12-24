// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8903 — on the Prepared path the built-in methods the realm knew only by name run their algorithm, whether called on
// a value of their kind or taken as a value. Each program logs many answers, which node's answers in a fresh realm
// check (some write a built-in).
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;
const LOG = `var out = "";
function log(...parts) { for (var i = 0; i < parts.length; i++) out += String(parts[i]) + (i + 1 < parts.length ? " " : "\\n"); }
`;

it.each([
  [
    "String methods over positions, padding, comparison and well-formedness",
    String.raw`var s = "a\ud83d\ude00b";
log(s.at(0), s.at(-1), s.at(9), s.at(-4), s.at(-5), "abc".at(), "abc".at(-0.5), "abc".at(Infinity));
log("abc".padStart(10,"12"), "abc".padEnd(8,"xyz"), "abc".padStart(3.9,"z")+"|", "abc".padStart(6)+"|", "a".padEnd(5,""), "a".padStart(NaN,"x"));
try { "a".padStart(Infinity,"x") } catch(e) { log(e.name, e.message) }
log("a\ud800b".isWellFormed(), s.isWellFormed(), "a\ud800".toWellFormed().charCodeAt(1), "\udc00\ud800\udc00".toWellFormed().charCodeAt(0));
log("a".localeCompare("b"), "b".localeCompare("a"), "a".localeCompare("a"), "undefined".localeCompare());
log("\u00e9".localeCompare("\u00e9"), "\u212b".localeCompare("\u212b"), "e\u0301".localeCompare("e\u0301"), "a".localeCompare("\u00e9"));
log("abc".normalize(), "abc".normalize("NFKD"), "\u672a\u5b9a".normalize("NFD") === "\u672a\u5b9a", "\u672a".localeCompare("a"));
try { "a".normalize("x") } catch(e) { log(e.name, e.message) }`,
  ],
  [
    "the texts and toJSON of a Date",
    String.raw`var d = new Date(86400000*400+3723004);
for (var t of [-62198755200000, 253402300800000, -8.64e15, 8.64e15]) log(new Date(t).toUTCString(), new Date(t).toDateString(), new Date(t).toTimeString());
log(d.toUTCString(), d.toDateString(), d.toTimeString(), new Date(NaN).toUTCString(), d.toJSON(), new Date(NaN).toJSON(), JSON.stringify({d:d}));
var f="".at; log(f.call("xyz",1));`,
  ],
  [
    "@@toPrimitive of Date.prototype",
    String.raw`var tp = Date.prototype[Symbol.toPrimitive], d = new Date(0);
var o = { toString: function () { return "s"; }, valueOf: function () { return 7; } };
log(tp.call(o, "string"), tp.call(o, "default"), tp.call(o, "number"), tp.name, tp.length);
function t(f) { try { return String(f()); } catch (e) { return e.name; } }
log(t(function () { return tp.call(o, "x"); }), t(function () { return tp.call(1, "string"); }), t(function () { return tp.call(o); }), t(function(){ return tp.call(undefined,"string")}));
log(d[Symbol.toPrimitive]("number"), d[Symbol.toPrimitive]("default"), d + 1, d - 1, String(d));
log(tp.call(function f() {}, "number"), typeof tp.call([1,2], "number"), tp.call({toString:null, valueOf:function(){return 3}}, "string"));
var desc = Object.getOwnPropertyDescriptor(Date.prototype, Symbol.toPrimitive);
log(desc.writable, desc.enumerable, desc.configurable, desc.value === tp);`,
  ],
  [
    "a Date whose @@toPrimitive is deleted, redefined or shadowed",
    String.raw`var d = new Date(3), key = Symbol.toPrimitive, text = String(d);
var method = Date.prototype[key];
log(d + 1 === text + "1", d == text, d - 1);
Object.defineProperty(d, key, { value: undefined, configurable: true }); log(d + 1);
Object.defineProperty(d, key, { value: null, configurable: true }); log(d + 1);
delete d[key]; log(d + 1 === text + "1");
delete Date.prototype[key]; log(d + 1, d == 3, String(d) === text);
Object.defineProperty(Date.prototype, key, { value: method, configurable: true }); log(d + 1 === text + "1");`,
  ],
  [
    "a Date whose prototype is changed, and an heir of Date.prototype that is no Date",
    String.raw`var d = new Date(3), e = new Date(3), text = String(e);
Object.setPrototypeOf(d, { valueOf: function () { return 9; }, toString: function () { return "dd"; } });
log(d + 1, d == 9, String(d), e + 1 === text + "1", e - 1);
var heir = Object.create(Date.prototype);
heir.valueOf = function () { return 7; }; heir.toString = function () { return "heir"; };
log(heir + 1, heir - 1, ({ valueOf: function () { return 5; } }) + 1);`,
  ],
  [
    "a program's own @@toPrimitive beside the realm's",
    String.raw`var o = { valueOf: function () { return 1; } };
o[Symbol.toPrimitive] = function () { return 2; };
log(o + 1, o * 2);`,
  ],
  [
    "property keys that convert to a Symbol",
    String.raw`var s = Symbol("k"), o = {}, conv = { toString: function () { return s; } }, conv2 = {}; conv2[Symbol.toPrimitive] = function (h) { return h === "string" ? s : 1; };
o[s] = 1;
log(o.hasOwnProperty(conv), o.propertyIsEnumerable(conv2), o.hasOwnProperty({}), Object.hasOwn(o, conv));
var lit = { [conv]: 4, [{}]: 5 }; log(lit[s], lit["[object Object]"]);
log(conv in o, Reflect.has(o, conv2));`,
  ],
  [
    "match and search where the program replaces their Symbol methods",
    String.raw`var seen=[];
var m={}; m[Symbol.match]=function(s){seen.push(typeof s, this===m, arguments.length); return "M"+s;}; m[Symbol.search]=function(s){return "S"+s};
log("abc".match(m), "abc".search(m), seen.join());
var n={toString:function(){return "b"}}; n[Symbol.match]=undefined; n[Symbol.search]=null;
log("abc".match(n)[0], "abc".search(n), "abc".match(n).index);
var bad={}; bad[Symbol.match]=5; try{"a".match(bad)}catch(e){log(e instanceof TypeError)}
log("a1b2".match(/[a-z]/g).join(), "xxa".search(/a/), "zz".match("q"), "a.b".search("."), String("a".match()));
var orig=RegExp.prototype[Symbol.match], os=RegExp.prototype[Symbol.search];
RegExp.prototype[Symbol.match]=function(s){return "own:"+this.source+":"+this.flags+":"+s};
RegExp.prototype[Symbol.search]=function(s){return this===undefined?0:"os:"+this.source+s};
log("abc".match("x"), "abc".match(/y/g), "abc".match(5), "abc".search("w"));
RegExp.prototype[Symbol.match]=orig; RegExp.prototype[Symbol.search]=os;
log("abc".match("c").index);
try{"".match.call(null, m)}catch(e){log(e.name)}
var o={toString:function(){throw new RangeError("x")}};`,
  ],
  [
    "Array methods on String objects",
    String.raw`var s=new String("abc"), A=Array.prototype;
log(A.every.call(s,function(v,i,o){return o instanceof String && typeof v==="string"}), A.map.call("xyz",function(v,i){return v+i}).join());
log(A.join.call(s,"-"), A.slice.call(s,1).join(), A.filter.call(s,function(v){return v>"a"}).length);
String.prototype[3]="q"; s[5]="z";
log(A.reduce.call(s,function(a,b){return a+b}), A.reduceRight.call("abc",function(a,b){return a+b}));
log(A.find.call(s,function(v){return v==="b"}), A.at.call(s,-1));
var n=0; A.forEach.call(new String("hé"),function(v,i,o){n+=v.length; o.extra=1}); log(n);
try{A.reduce.call(new String(""),function(){})}catch(e){log(e.name)}
log(A.some.call(s,function(v){return v==="q"}), A.sort===undefined);
log(A.indexOf.call(s,"c"), A.lastIndexOf.call(s,"q"), A.includes.call("abc","b"), A.lastIndexOf.call(new String("aba"),"a"));
log((function(){return arguments.length+arguments[1]}).apply(null,new String("xy")));
try{A.sort.call(new String("ba"))}catch(e){log(e.name)}
log(A.flat.call(new String("pq")).join(), A.indexOf.call(s,"b",-1));
try{A.reverse.call(new String("ba"))}catch(e){log(e.name)}
log(Array.from(A.entries.call("xy")).join("|"));`,
  ],
  [
    "the text of an object whose chain has no root",
    String.raw`function line(text) { out += text + "\n"; }
var n=Object.create(null);
function t(f){try{return f()}catch(e){return e.constructor.name}}
line(t(function(){return ""+n}) + " " + t(function(){return String(n)}) + " " + t(function(){return "a".charAt(n)}) + " " + t(function(){return +n}));
var v=Object.create(null); v.valueOf=function(){return 7};
line(t(function(){return String(v)}) + " " + t(function(){return v+1}) + " " + t(function(){return String(v)}));
var d=Object.create({}); line(String(d) + " " + (d+"") + " " + String(Object.create([1,2])) + " " + (String(Object.create(Object.create(null))===n)));
var w=Object.create(null); w.valueOf=function(){return {}}; line(t(function(){return String(w)}));
var o={a:1}; Object.setPrototypeOf(o,null); line(t(function(){return o+""}));`,
  ],
  [
    "Object.prototype.__proto__",
    String.raw`function t(f){try{return f()}catch(e){return e.constructor.name}}
var d=Object.getOwnPropertyDescriptor(Object.prototype,"__proto__"), get=d.get, set=d.set;
log(typeof get, get.name, set.name, set.length, d.enumerable, d.configurable);
var p={}, o=Object.create(p);
log(get.call(o)===p, get.call({})===Object.prototype, get.call(Object.create(null)), t(function(){return get.call(null)}), get.call(5)===Number.prototype);
log(set.call(o,null), Object.getPrototypeOf(o), set.call(o,3), t(function(){return set.call(undefined,{})}), t(function(){return set.call(null,1)}), set.call(4,{}));
var a={x:1}, b={}; b.__proto__=a; log(b.x, b.__proto__===a, Object.keys(b).length);
log(t(function(){a.__proto__=b}), t(function(){Object.prototype.__proto__={}}), Object.prototype.__proto__=null);
var f=Object.freeze({}); log(t(function(){"use strict"; f.__proto__={}}));
var n=Object.create(null); n.__proto__=7; log(n.__proto__, Object.keys(n).join());
log((function(){}).__proto__===Function.prototype, [].__proto__===Array.prototype, "s".__proto__===String.prototype);
var q=new Proxy({}, {setPrototypeOf:function(){throw new RangeError}}); log(t(function(){q.__proto__={}}), q.__proto__===Object.prototype);
var k="__pro"+"to__"; var z={}; z[k]=a; log(z.x, z[k]===a);
var lit={__proto__:a}; log(lit.x, "__proto__" in {}, {}.hasOwnProperty("__proto__"), Object.prototype.hasOwnProperty("__proto__"));`,
  ],
])("answers as node: %s", (_label, source) => agreesWithNode(LOG + source, true, runnerOptions(), freshRealmOut), SLOW);

it.each([
  [
    "normalize of a string the form may change",
    `var out = "A\\u030a".normalize("NFC");`,
    "String.prototype.normalize of a string a normalization form may change",
  ],
  ...[
    ["\\u00e9", "e\\u0301"],
    ["\\u212b", "\\u00c5"],
  ].map(([text, other]) => [
    `localeCompare of ${text} and ${other}, which are canonically equivalent`,
    `var out = String("${text}".localeCompare("${other}"));`,
    "String.prototype.localeCompare of a string whose normal form is not known",
  ]),
  [
    "a match whose RegExp.prototype lost @@match",
    `var out = ""; delete RegExp.prototype[Symbol.match]; try { "a".match("x"); } catch (e) {}`,
    "String.prototype.match: unknown @@match lookup",
  ],
])(
  "stops by name at %s",
  async (_label, source, reason) => {
    expect(await abortsAtRunTime(source, runnerOptions(), reason, freshRealmOut)).toBeDefined();
  },
  SLOW,
);
