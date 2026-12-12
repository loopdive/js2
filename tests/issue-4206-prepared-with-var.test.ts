// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, describe, expect, it, vi } from "vitest";
import { agreesWithNode, refusal, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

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

  it("keeps a function-scoped dynamic with outside the Script var plan", async () => {
    const source = "function f(){ var o = {}; with(o){var x = 1;} return x; } f();";
    expect(await refusal(source, runnerOptions())).toContain("with target/body outside the closed-object IR slice");
  });

  it.each(["var inner = {}; with({x:1}){with(inner){var x = 2;}}", "with({x:1}){with({}){var x = 2;}}"])(
    "refuses an initializer requiring resolution through two with environments",
    async (source) => {
      expect(await refusal(source, runnerOptions())).toContain("nested var declaration");
    },
  );

  it.each(["var o = {x: 1}; with(o){var y = x;}", "var a = []; with(a){var values = 1;}"])(
    "refuses a with var requiring further environment lookup",
    async (source) => {
      expect(await refusal(source, runnerOptions())).toContain("nested var declaration");
    },
  );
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

  it("keeps masked array names outside HasProperty-only resolution", async () => {
    expect(await refusal("var values=1; with([]){values++;}", runnerOptions())).toContain("with target/body outside");
  });
});
