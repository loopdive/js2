// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

describe("Prepared Script var declarations in with", () => {
  it.each([
    [
      "keeps the hoisted binding when no object property is present",
      "var o = {}; var before = function(){ return x; }; var out = String(before()); " +
        "with(o){ var x = 'written'; } out += ',' + before() + ',' + String(o.x);",
    ],
    [
      "sets the property and keeps the outer binding undefined",
      "var o = {x: 2}; with(o){ var x = 7, y = 9; } var out = String(o.x) + ',' + String(x) + ',' + String(y);",
    ],
    [
      "runs object coercion once even when the declaration is bare",
      "var calls = 0; function receiver(){ calls++; return null; } var out = ''; " +
        "try { with(receiver()){ var x; } } catch(e){ out = e.name; } out += ',' + String(calls) + ',' + String(x);",
    ],
    [
      "retains the outer Unicode string when the object receives an ASCII initializer",
      "var word = '雪🚲'; var target = { word: 'before' }; " +
        "with(target){ var word = 'A'; } " +
        "function observe(local){return local + ',' + local.length + ',' + local.charCodeAt(0);}" +
        "var out = observe(word) + ',' + target.word;",
    ],
    [
      "uses the new ASCII string in the enclosing binding when the property is missing",
      "var word = '雪🚲'; var target = {}; with(target){ var word = 'A'; } " +
        "var out = word + ',' + word.length + ',' + word.charCodeAt(0) + ',' + String(target.word);",
    ],
    [
      "uses the receiver for an inherited setter",
      "var proto = {set x(v){ this.y = v; }}; var receiver = Object.create(proto); " +
        "with(receiver){ var x = 8; } var out = String(receiver.y) + ',' + String(x);",
    ],
  ])("%s", (_label, source) => agreesWithNode(source, true, runnerOptions()), 180_000);

  it.each([
    [
      "stores into the hoisted binding of a function",
      "function f(){ var o = {}; with(o){var x = 1;} return x; } var out = String(f());",
    ],
    [
      "finds the name in the outer of two objects, the inner one held by a variable",
      "var inner = {}, outer = {x:1}; with(outer){with(inner){var x = 2;}} var out = outer.x + ',' + inner.x + ',' + x;",
    ],
    [
      "finds the name in the outer of two objects",
      "var outer = {x:1}; with(outer){with({}){var x = 2;}} var out = outer.x + ',' + x;",
    ],
    ["reads the initializer from the object", "var o = {x: 1}; with(o){var y = x;} var out = y + ',' + String(o.y);"],
  ])("%s", (_label, source) => agreesWithNode(source, true, runnerOptions()), 180_000);
});

describe("Prepared with update references", () => {
  it.each([
    [
      "absent property updates the outer variable",
      "var x = 4; var o = {}; with(o){++x;} var out = x + ',' + String(o.x);",
    ],
    [
      "inherited getter and setter use the receiver",
      "var x = 5; var o = Object.create({get x(){return '6';},set x(v){this.y=v;}}); with(o){x++;} var out = x + ',' + o.y;",
    ],
    [
      "thrown getter stops the update",
      "var x=4, caught=0; var o={get x(){throw 42;}}; try {with(o){x++;}} catch(e){caught=e;} var out = x + ',' + caught;",
    ],
    [
      "null receiver is evaluated once",
      "var x=3,calls=0,caught=''; function get(){calls++;return null;} try{with(get()){x++;}}catch(e){caught=e.name;} var out = x + ',' + calls + ',' + caught;",
    ],
  ])("%s", (_label, source) => agreesWithNode(source, true, runnerOptions()), 180_000);

  it("keeps the original Reference after a getter deletes the property", async () => {
    // ES5.1 §11.13.2 performs PutValue on the original reference. Node 25.9.0
    // instead updates the outer x here, so assert the original Test262 semantics.
    const source = "var x = 20; var o = {get x(){delete this.x; return 6;}}; with(o){x *= 3;}";
    expect(await runPrepared(source + "if(x !== 20 || o.x !== 18) throw 1;", runnerOptions())).toBe("returned");
    expect(await runPrepared(source + "if(x === 20 && o.x === 18) throw 1;", runnerOptions())).toBe("threw");
  });

  it("retains the selected nested receiver after its getter deletes the property", async () => {
    const source = "var outer={x:1};var inner={get x(){delete this.x; return 3;}};with(outer){with(inner){x *= 4;}}";
    expect(await runPrepared(source + "if(inner.x !== 12 || outer.x !== 1) throw 1;", runnerOptions())).toBe(
      "returned",
    );
    expect(await runPrepared(source + "if(inner.x === 12 && outer.x === 1) throw 1;", runnerOptions())).toBe("threw");
  });

  it.each([
    [
      "inner receiver read once through the outer object",
      "var calls=0;var o={x:3};var a={get child(){calls++;return o;}};with(a){with(child){x++}}var out=calls+':'+o.x;",
    ],
    [
      "three scopes choose the nearest receiver",
      "var child={x:7};var o={layer:{child:{x:4}}};with(o){with(layer){with(child){x++}}}var out=child.x+':'+o.layer.child.x;",
    ],
    [
      "a missing Script binding throws and a live global property is updated",
      "var caught='';var a={};var b={};try{with(a){with(b){missingName++}}}catch(e){caught=e.name;}this.dynamicName=6;with(a){with(b){dynamicName++}}var out=caught+':'+this.dynamicName;",
    ],
    [
      "a function uses its enclosing parameter when both objects lack the name",
      "function f(x){var a={};var b={};with(a){with(b){x++}}return x;}var out=String(f(6));",
    ],
  ])("%s", (_label, source) => agreesWithNode(source, true, runnerOptions()), 180_000);

  it("keeps masked array names in the outer scope", () =>
    agreesWithNode("var values=1; with([]){values++;}var out=String(values);", true, runnerOptions()));
});

describe("Prepared with literal assignments and abrupt completions", () => {
  it.each([
    [
      "calls an inherited setter on the selected object and stops after the thrown getter",
      "var calls='',proto={set x(v){calls+=v;this.seen=v;},get y(){calls+='g';throw 42;}};" +
        "var o=Object.create(proto),caught;try{with(o){x=1;x=2;throw y;x=7;}}catch(e){caught=e;}" +
        "var out=calls+':'+o.seen+':'+caught;",
    ],
    [
      "resolves each nested receiver once and throws from the innermost binding",
      "var n=0,x=11,child={x:3},o={get child(){n++;return child;}};var caught;" +
        "try{with(o){with(child){x=5;throw x;}}}catch(e){caught=e;}var out=n+':'+caught+':'+child.x+':'+x;",
    ],
    [
      "runs finally when a labelled continue crosses the object environment",
      "var o={x:1},n=0;outer:for(var i=0;i<2;++i){try{with(o){x=3;continue outer;x=7;}}finally{n++;}}" +
        "var out=n+':'+o.x;",
    ],
    [
      "restores Script lookup after a break",
      "this.x=12;var o={x:1},n=0;outer:while(true){try{with(o){x=3;break outer;x=7;}}finally{n++;}}" +
        "var out=x+':'+o.x+':'+n;",
    ],
    [
      "uses the catch parameter and block-local let when the object lacks the key",
      "this.x=10;var a,b,o={};try{throw 1;}catch(x){with(o){x=4;}a=x;}" +
        "{let x=2;with(o){x=9;}b=x;}var out=x+':'+a+':'+b;",
    ],
    [
      "keeps function parameters separate from the Script property",
      "this.x=17;function f(x,o){with(o){x=5;}return x;}with({x:3}){x=7;}var out=f(1,{})+':'+f(2,{x:3})+':'+x;",
    ],
    [
      "keeps the outer Script lookup when a nested activation has an eval-named property",
      "this.x=7;function read(){return ({eval:3}).eval;}with({x:1}){x=2;}var out=x+':'+read();",
    ],
    [
      "creates a writable configurable enumerable global for a sloppy unresolvable assignment",
      "with({}){fresh=7;}var d=Object.getOwnPropertyDescriptor(this,'fresh');" +
        "var out=d.value+':'+d.writable+':'+d.enumerable+':'+d.configurable;",
    ],
    [
      "retains an existing nonwritable global on silent assignment",
      "Object.defineProperty(this,'x',{value:19});with({}){x=2;}var out=String(this.x);",
    ],
    [
      "throws ReferenceError when neither the target nor its outer environments supply the thrown name",
      "var caught;try{with({}){throw missing;}}catch(e){caught=e.name;}var out=caught;",
    ],
  ])("%s", (_label, source) => agreesWithNode(source, true, runnerOptions(), freshRealmOut), 180_000);

  it("stores into the parameter, not the global property of its name", () =>
    agreesWithNode(
      "this.x=17;function f(x,o){with(o){x=5;}return x;}var out=f(1,{})+':'+x;",
      true,
      runnerOptions(),
      freshRealmOut,
    ));

  it("runs beside a var of a direct eval in the Script environment", async () => {
    const source = "this.x=7;eval('var x=6;');with({x:4}){x=8;}if(x!==6)throw 1;";
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  });

  it.each([
    ["reads a member of the object it runs in", "var o={x:1};with(o){x=o.x;}var out=String(o.x);"],
    [
      "throws in front of a lexical of the block",
      "var o={},caught;try{with(o){throw 1;let x=2;}}catch(e){caught=e;}var out=String(caught);",
    ],
  ])("%s", (_label, source) => agreesWithNode(source, true, runnerOptions()), 180_000);

  it.each([
    "var values=1;with([]){values=3;}var out=String(values);",
    "var values=1,out;try{with([]){throw values;}}catch(e){out=String(e);}",
    "with([]){var values=1;}var out=String(values);",
    "with([]){for(var values of [1]);}var out=String(values);",
    "with([]){var {values}={values:1};}var out=String(values);",
  ])("leaves the names an array masks to the outer scope: %s", (source) =>
    agreesWithNode(source, true, runnerOptions()),
  );
});
