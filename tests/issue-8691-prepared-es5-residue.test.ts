// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8691: the ES5 residue on the Prepared path: parenthesized assignment targets, built-in names bound in an inner
// scope, `with (arguments)`, and operands on the dynamic carrier.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 240_000;

const agrees = (name: string, source: string) =>
  it(name, async () => agreesWithNode(source, true, runnerOptions(), freshRealmOut), SLOW);

agrees(
  "a parenthesized target is the target: names, members, compounds, updates",
  String.raw`var out="";(out)="a"; (out)+="b"; ((out))+="c"; var o={p:1}; (o.p)=2; (o["q"])=3; (o.p)+=5; (o.p)++; --(o["q"]); out+=o.p+","+o.q; var r=((o.z)=4)+((o["y"])=5); out+=r+o.z+o.y;`,
);

agrees(
  "a parenthesized name gives an anonymous function no name (\u00a713.15.2)",
  String.raw`var f,g; (f)=function(){}; g=(function(){}); var h=function(){}; function l(){ var a; (a)=()=>1; return "["+a.name+"]"; } var out="["+f.name+"]["+g.name+"]["+h.name+"]"+l();`,
);

agrees(
  "a parenthesized write of a function declaration is seen by every reader",
  String.raw`function f(){return 1} function g(){ (f)=function(){return 2}; } var out=""+f(); g(); out+=f();`,
);

agrees(
  "a parenthesized write keeps numeric, string and captured slots right",
  String.raw`function s(){var n=0; for(var i=0;i<5;i++){ (n)=n+1.5; } return n} function t(){var x="a"; (x)=x+1; (x)=3; return x+1} function b(){ var s=""; for(var i=0;i<5;i++) s+="x"; (s)=7; return s+1 } function w(){ var i=0; (i)=1.5; return i|0 } function j(){ var k=0; for (k=0;k<4;(k)=k+1); return k } function u(){ var c=1; function inc(){ (c)=c+1; (c)+=2; (c)++; } inc(); inc(); return c } var out=[s(),t(),b(),w(),j(),u()].join();`,
);

agrees(
  "a parenthesized write of a const, an unresolvable name, a getter and a frozen property fails as node's does",
  String.raw`const k=1; var out=""; try{(k)=2}catch(e){out+=e.name} (zz)=1; out+=zz; (function(){"use strict"; try{(yy)=1}catch(e){out+=e.name} var o={get a(){return 1}}; try{(o.a)=2}catch(e){out+=e.name} var fz=Object.freeze({m:1}); try{(fz.m)=2}catch(e){out+=e.name}})();`,
);

agrees(
  "a parenthesized member write runs an inherited setter",
  String.raw`var out=""; Object.defineProperty(Object.prototype,"sx",{set:function(v){out+="set"+v+typeof this},get:function(){return 9},configurable:true}); var o={}; (o.sx)=1; (o.sx)+=2; (o["sx"])=3; out+=o.hasOwnProperty("sx"); delete Object.prototype.sx; (o.sx)=4; out+=o.sx;`,
);

agrees(
  "a parenthesized write of `arguments`, a mapped formal and an element",
  String.raw`function f(a){ (arguments)=[7]; return arguments[0]+a } function g(a){(a)=5; return arguments[0]} function h(a){"use strict"; (a)=5; return arguments[0]} function m(a){ (arguments[0])=8; (arguments[0])++; return a} function c(a){ (a)+=1; (a)++; return arguments[0]} var out=[f(1),g(1),h(1),m(1),c(1)].join();`,
);

agrees(
  "a built-in stays pristine beside a function-local binding of its name",
  String.raw`function mk(){ function TypeError(m){this.m=m} return new TypeError(4).m } var out=""+mk()+TypeError.name+(new TypeError("q") instanceof Error)+(TypeError===TypeError.prototype.constructor); try{null.x}catch(e){out+=(e instanceof TypeError)}`,
);

agrees(
  "a parameter and a local of a built-in's name are the function's own",
  String.raw`var out=""; function f(RangeError){ return typeof RangeError+(function(){return RangeError})() } out+=f(3)+typeof RangeError; function g(){ var RangeError=1; RangeError+=2; RangeError++; return RangeError } out+=g()+RangeError.name;`,
);

agrees(
  "block, catch, loop and class bindings of a built-in's name end with their scope",
  String.raw`var out=""; { let Map=4; Map=5; out+=Map } out+=Map.name; try{throw 1}catch(Set){out+=Set} out+=Set.name; for(let Date=0;Date<2;Date++) out+=Date; out+=typeof Date;`,
);

agrees(
  "a block function of a built-in's name inside a function",
  String.raw`var out=""; function f(){ if(true){ function Boolean(){return 7} } return Boolean() } out+=f()+Boolean(0); var e=function Error(){return Error.length}; out+=e()+Error.name; class K{ m(Array){return Array} } out+=new K().m(2)+Array.name;`,
);

agrees(
  "a static off a local of a built-in's name is the local's",
  String.raw`var out=""; function f(){ var Object={keys:function(){return "own"}}; return Object.keys({a:1}) } out+=f()+Object.keys({a:1,b:2});`,
);

agrees(
  "Number predicates of values of every kind",
  String.raw`var vs=[1,1.5,NaN,"1","NaN",Infinity,-0,true,null,undefined,{},{valueOf:function(){return 1}},new Number(1),new Number(NaN),9007199254740992,function(){},Symbol("s")]; var out=""; for(var i=0;i<vs.length;i++) out+=[Number.isNaN(vs[i]),Number.isFinite(vs[i]),Number.isInteger(vs[i]),Number.isSafeInteger(vs[i])].map(function(b){return b===true?1:b===false?0:"x"}).join("")+",";`,
);

agrees(
  "Number predicates of objects, functions, a missing argument and a getter's one read",
  String.raw`var out=""+Number.isNaN({})+Number.isNaN(function(){})+Number.isFinite([1])+Number.isInteger(new Number(1))+Number.isNaN()+typeof Number.isNaN({}); function f(x){ return Number.isNaN(x) || !Number.isFinite(x) } out+=","+f(NaN)+f("a")+f(3); var n=0; var o={get v(){n++; return NaN}}; out+=Number.isNaN(o.v)+","+n;`,
);

agrees(
  "+ of objects with every kind of operand",
  String.raw`var o={valueOf:function(){return 3}}; var out=""+(o+null)+(o+undefined)+(o+true)+([]+o)+([1,2]+[3])+(o+"s"); var u; out+=(u+o)+(1+o)+(o+1);`,
);

agrees(
  "+ of an operand no proof covers",
  String.raw`function g(x,y){return x+y} var out=""+g({},1)+([]+null)+({}+[])+(new String("q")+{})+(new Number(2)+null); class A{ toString(){return "A!"} } out+=(new A+{})+({}+new A);`,
);

agrees(
  "+ evaluates and converts in order, and throws",
  String.raw`var out=""; var log=[]; var a={valueOf:function(){log.push("a");return 1}}, b={toString:function(){log.push("b");return "z"},valueOf:function(){log.push("bv"); return {}}}; out+=(a+b)+log.join(); try{ ({[Symbol.toPrimitive]:function(){return {}}})+a }catch(e){out+=e.name} try{ Symbol()+a }catch(e){out+=e.name}`,
);

agrees(
  "with (arguments): the formals, `length` and `callee`",
  String.raw`function f(a){ with(arguments){ a=3; length } return arguments[0]+","+a } function g(a){ with({a:1}){a=2} return arguments[0]+","+a } function h(){ with(arguments){ return length+typeof callee+(callee===h)+typeof arguments } } var out=[f(1),g(1),h(1,2,3)].join(";");`,
);

agrees(
  "with around a use of `arguments`: a shadowing object, a rebinding, closures",
  String.raw`function f(){ with({arguments:5}){ return arguments } } function g(){ with({}){ arguments=6 } return arguments } function h(a){ with(arguments){ length=9; } return arguments.length+Object.keys(arguments).join() } function k(a,b){ var r=[]; with(arguments){ r.push((function(){return length})()); } return r.join() } var out=[f(1),g(1),h(1),k(1,2)].join(";");`,
);

agrees(
  "with (arguments) reads what Object.prototype gains, and maps stores",
  String.raw`Object.prototype.foo="pf"; function f(){ with(arguments){ return typeof foo+foo } } var out=f(); delete Object.prototype.foo; function g(){ with(arguments){ return typeof foo } } out+=g(); function h(a,b){ with(arguments){ a=b } return arguments[0]+arguments[1] } out+=h(1,2); function m(a){ with({x:1}){ (a)=x+4 } return arguments[0] } out+=m(0);`,
);

agrees(
  "with (arguments) in a constructor, and of a formal",
  String.raw`function f(x){ with(x){ return a } } function g(a){ with(a){ return arguments.length+z } } var out=f({a:1},2)+g({z:"z"},1,2); function T(){ with(arguments){ this.q=callee.length+length } } out+=new T(1,2).q;`,
);

agrees(
  "`Symbol.x in v` of a well-known symbol",
  String.raw`var vs=[[],{},function(){},new Map(),new Set(),Math,JSON]; var out=""; for(var i=0;i<vs.length;i++) out+=(Symbol.toStringTag in vs[i])+","; var o={}; o[Symbol.toStringTag]="T"; out+=Symbol.toStringTag in o; Object.prototype[Symbol.toStringTag]="P"; out+=(Symbol.toStringTag in []); delete Object.prototype[Symbol.toStringTag]; out+=(Symbol.toStringTag in []);`,
);
