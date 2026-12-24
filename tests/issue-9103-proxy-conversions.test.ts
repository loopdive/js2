// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9103) A proxy converted to a primitive and serialized by JSON.stringify, by its internal methods.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const ROWS = `
var out = [], log = [];
function t(f) { try { out.push(String(f())); } catch (e) { out.push(e.name); } }
function traced(o) { return new Proxy(o, new Proxy({}, { get: function (t, k) { log.push(k); return undefined; } })); }
`;
const CONVERSIONS = `
t(function(){ var p=new Proxy(function(){},{}); return Function.prototype.toString.call(p); });
t(function(){ var p=new Proxy(function(){},{}); return ""+p; });
t(function(){ var p=new Proxy(class {},{}); return String(p); });
t(function(){ var p=new Proxy({},{}); return ""+p; });
t(function(){ var p=new Proxy([1,2],{}); return ""+p; });
t(function(){ var p=new Proxy({},{}); return Function.prototype.toString.call(p); });
t(function(){ var p=new Proxy({valueOf:function(){return 4;}},{}); return p*2+(p+1); });
t(function(){ var s=[]; var p=new Proxy({},{get:function(t,k){s.push(String(k)); return t[k];}}); var r; try{ r=""+p;}catch(e){r=e.name} return r+s.join(); });
t(function(){ var p=new Proxy(new Proxy({toString:function(){return "in"}},{}),{}); return ""+p; });
t(function(){ var p=new Proxy({[Symbol.toPrimitive]:function(h){return h}},{}); return ""+p+String(p)+(p*1); });
t(function(){ var p=new Proxy(Object.create(null),{}); return ""+p; });
t(function(){ var p=new Proxy({valueOf:function(){return 3}},{}); return (p==3)+","+(p<4)+","+(p-1)+","+Number(p); });
t(function(){ var r=Proxy.revocable({},{}); r.revoke(); return ""+r.proxy; });
t(function(){ var p=new Proxy([1,[2]],{}); return p+""+[p,p]; });
t(function(){ var p=new Proxy(function(){return 1},{}); return p*1; });
t(function(){ var p=new Proxy({},{}); return \`\${p}\`; });
t(function(){ var p=new Proxy(new Date(0),{get:function(t,k){ if(k===Symbol.toPrimitive) return undefined; return k==="valueOf"?function(){return 5}:function(){return "s"}; }}); return p+""; });
t(function(){ var p=new Proxy(new Number(7),{get:function(t,k){ var v=t[k]; return typeof v==="function"?v.bind(t):v; }}); return p+1; });
`;
const TEXTS = `
t(function(){ return JSON.stringify(new Proxy({a:1,b:[2]},{})); });
t(function(){ return JSON.stringify(new Proxy([1,{c:3}],{})); });
t(function(){ return JSON.stringify({p:new Proxy([1],{}),q:new Proxy({z:1},{})}, null, 2); });
t(function(){ return JSON.stringify(new Proxy(function(){},{})); });
t(function(){ return JSON.stringify([new Proxy(function(){},{}), new Proxy(new Proxy([],{}),{})]); });
t(function(){ var r=Proxy.revocable([],{}); r.revoke(); return JSON.stringify(r.proxy); });
t(function(){ return JSON.stringify(new Proxy({toJSON:function(k){return "j"+k}},{})); });
t(function(){ var s=JSON.stringify(traced({a:1,b:2})); var l = s + log; log = []; return l; });
t(function(){  var s=JSON.stringify(traced([5,6])); var l = s + log; log = []; return l; });
t(function(){ return JSON.stringify({a:1,b:2,c:3}, new Proxy(["a","c"],{})); });
t(function(){ return JSON.stringify(new Proxy(new Number(4),{})); });
t(function(){ var o={}; var p=new Proxy(o,{}); o.x=p; return JSON.stringify(p); });
t(function(){ return JSON.stringify(new Proxy({},{ownKeys:function(){return ["k","l"]},getOwnPropertyDescriptor:function(t,k){return {value:9,enumerable:k==="k",configurable:true}},get:function(t,k){return k==="toJSON"?undefined:"v"+String(k)}})); });
t(function(){ return JSON.stringify({a:1,b:2}, new Proxy(function(k,v){return typeof v==="number"?v+1:v},{})); });
t(function(){ return JSON.stringify({a:{b:[1,"x",null,true,undefined]}}); });
`;

it.each([
  ["ToPrimitive asks a proxy's methods, or its target's", CONVERSIONS],
  ["JSON.stringify runs the traps in order", TEXTS],
])("%s", (_, program) => agreesWithNode(`${ROWS}${program}out = out.join("|");`, true, runnerOptions()), 600_000);
