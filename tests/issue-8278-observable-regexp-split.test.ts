// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { it } from "vitest";
import { agreesWithNode, runnerOptions, freshRealmOut } from "./helpers/prepared-node-agreement.js";

const check = (body: string) => agreesWithNode(body, true, runnerOptions(), freshRealmOut);
it("orders flags, construction and limit conversion even for a zero uint32 limit", async () => {
  await check(`
 var trace="", rx={constructor:function(){}},split=RegExp.prototype[Symbol.split];
 Object.defineProperty(rx,"flags",{get:function(){trace+="F";return "i";}});
 rx.constructor[Symbol.species]=function(r,f){ trace+=r===rx?f:"!";return {exec:function(){throw 42;}};};
 var a=split.call(rx,"ab",{valueOf:function(){trace+="L";return 4294967296;}});
 var out=trace+"|"+a.length;
 `);
}, 180000);

it("reads exec again, advances over whole Unicode characters and stops before the next capture getter", async () => {
  await check(`
 var trace="",rx={flags:"u",constructor:function(){}},split=RegExp.prototype[Symbol.split];
 var match={length:3,1:"first"};
 Object.defineProperty(match,"2",{get:function(){throw 77;}});
 var fake={lastIndex:0,exec:function(){
 trace+=this.lastIndex;
 this.exec=function(){trace+=this.lastIndex;this.lastIndex=3;return match;};
 return null;
 }};
 rx.constructor[Symbol.species]=function(){return fake;};
 var a=split.call(rx,"\\uD83D\\uDE00xy",2);
 var out=trace+"|"+a.join(",")+"|"+fake.lastIndex;
 `);
}, 180000);

it("preserves captures, the exposed native splitter and the original cursor", async () => {
  await check(`
 var rx=/x/y, saved=/(b)/y;
 rx.lastIndex=5;
 rx.constructor=function(){};
 rx.constructor[Symbol.species]=function(){return saved;};
 var a=rx[Symbol.split]("abcbd",-1);
 var out=a.join(",")+"|"+rx.lastIndex+"|"+saved.lastIndex;
 `);
}, 180000);

it("observes empty input, failure of a strict cursor write and an invalid exec result", async () => {
  await check(`
 var trace="", rx={constructor:function(){},flags:""},split=RegExp.prototype[Symbol.split];
 var fake={exec:function(s){trace+="E";return s===""?null:1;}};
 rx.constructor[Symbol.species]=function(){return fake;};
 var a=split.call(rx,"");
 try{split.call(rx,"x");}catch(e){trace+=e instanceof TypeError?"T":"!";}
 Object.defineProperty(fake,"lastIndex",{writable:false});
 try{split.call(rx,"x");}catch(e){trace+=e instanceof TypeError?"W":"!";}
 var out=trace+"|"+a.length+"|"+a[0];
 `);
}, 180000);
