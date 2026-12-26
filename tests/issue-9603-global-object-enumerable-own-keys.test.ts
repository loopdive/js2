// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9603) The enumerable own keys of the standalone Script global object: Object.keys, Object.defineProperties and
// Object.create's properties read them from the object's key table, as a for-in (#8045) and getOwnPropertyNames
// (#9011) do.
import { describe, expect, it } from "vitest";
import { agreesWithNode, runnerOptions, runPrepared, scriptRealmOut } from "./helpers/prepared-node-agreement.js";

const probes = {
  // A declaration, a created property and a defined one are enumerable, a non-enumerable define and a built-in are not.
  keys:
    'function f(){} var a=1; this.made=2; Object.defineProperty(this,"hidden",{value:3,configurable:true});' +
    'Object.defineProperty(this,"shown",{value:4,enumerable:true,configurable:true}); var out=Object.keys(this).join();',
  // Every enumerable value is read, a declared function's too, before the first define.
  defineProperties:
    "function f(){} f.value=1; var a={value:2,enumerable:true}; this.c={get:function(){return 3;}};" +
    "var o={}; var out={}; Object.defineProperties(o,this); out=[o.f,o.a,o.c,Object.keys(o).join()].join();",
  // A value that is no object is a TypeError, before a later key's getter runs.
  defineThrows:
    'var out=""; var seen=false; Object.defineProperty(this,"p",{get:function(){seen=true;return {};},enumerable:true,' +
    "configurable:true}); try{Object.defineProperties({},this);}catch(e){out=e.name;} out+=seen;",
  create:
    'var a={value:5}; var out={value:0}; out=Object.create(null,this); out=out.a+","+Object.getOwnPropertyNames(out);',
  // A Symbol key the object stores is no name.
  namesWithoutSymbols: 'var s=Symbol("q"); this[s]=1; var out=typeof Object.getOwnPropertyNames(this).pop();',
  // A built-in made enumerable keeps its place before the declared keys, in every walk.
  builtinOrder:
    'Object.defineProperty(this,"Math",{enumerable:true}); var n=Object.getOwnPropertyNames(this);' +
    'var out=Object.keys(this).join()+"|"+(n.indexOf("Math")<n.indexOf("out"))+"|"; for (var k in this) out+=k+",";',
  // A deleted and re-created built-in follows the declared keys.
  recreatedBuiltin: "delete this.JSON; this.JSON=1; var out=Object.keys(this).join();",
  // JSON.stringify reads every value, a declared function's too.
  stringify: 'function f(){} var a=1; var out=""; out=JSON.stringify(this);',
  values: 'function f(){return 1} var a=1; var v=Object.values(this); var out=v[0]()+"|"+v[1];',
  entries:
    'function f(){} var a=1; var out="";' +
    "out=Object.entries(this).map(function(e){return e[0]+typeof e[1]}).join();",
  assign: 'function f(){return 1} var a=1; var o=Object.assign({}, this); var out=o.f()+"|"+o.a;',
  spread: 'function f(){return 1} var a=1; var o={...this}; var out=o.f()+"|"+o.a;',
};

describe("#9603 the enumerable own keys of the standalone Script global object", () => {
  for (const [name, program] of Object.entries(probes)) {
    it(
      name,
      async () => {
        await agreesWithNode(program, true, runnerOptions(), scriptRealmOut);
      },
      120_000,
    );
  }

  // The object reaches the call through a name and a parameter. ECMA-262 GlobalDeclarationInstantiation creates the
  // function's property before the vars'; node's `vm` context lists it after them.
  it("keysOfAlias", async () => {
    const program =
      'var a=1; var g=this; function keys(o){return Object.keys(o);} var out=keys(g).join()+"|"+keys({b:2});';
    expect(await runPrepared(program + 'if(out!=="keys,a,g,out|b")throw 1;', runnerOptions())).toBe("returned");
    expect(await runPrepared(program + 'if(out==="keys,a,g,out|b")throw 1;', runnerOptions())).toBe("threw");
  }, 120_000);

  // A sloppy function's `this` is the global object.
  it("keysOfSloppyThis", async () => {
    const program = "var a=1; function k(){return Object.keys(this);} var out=k().join();";
    expect(await runPrepared(program + 'if(out!=="k,a,out")throw 1;', runnerOptions())).toBe("returned");
  }, 120_000);
});
