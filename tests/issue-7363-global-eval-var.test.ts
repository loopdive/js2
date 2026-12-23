// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

describe("global EvalDeclarationInstantiation", () => {
  it.each([
    [
      "throws SyntaxError on an enclosing Script lexical declaration",
      "let f=14; try{eval('var f');throw 1}catch(e){if(!(e instanceof SyntaxError))throw 2;}",
    ],
    ["creates an uninitialized eval var at the call", "eval('var f');f;"],
    ["assigns an ordinary var initializer", "eval('var f=37');if(f!==37)throw 1;"],
    ["joins constant source strings before parsing", "eval('var f=' + ('3' + '7'));if(f!==37)throw 1;"],
    [
      "publishes indirect eval's var and block function on the global object",
      "(0,eval)('var f;{function f(){return 37;}}');if(f()!==37 || this.f!==f)throw 1;",
    ],

    [
      "publishes the lexical function when its declaration runs",
      "eval('{function f(){ return 37; }}');if(f()!==37)throw 1;",
    ],
    [
      "throws on bare reads until eval instantiates the binding",
      "try{f;throw 1}catch(e){if(!(e instanceof ReferenceError))throw 2;}eval('var f');if(f!==undefined)throw 3;",
    ],
    [
      "instantiates the binding even if the block is skipped",
      "eval('if(false){function f(){}}');if(f!==undefined)throw 1;",
    ],
    ["preserves a previous value at a second eval site", "eval('var f=19');eval('var f');if(f!==19)throw 2;"],
    [
      "instantiates a direct function before statements and copies the block binding only when reached",
      "(0,eval)('if(f()!==1)throw 1;switch(1){case 1:if(f()!==2||this.f()!==1)throw 2;" +
        "function f(){return 2;}}function f(){return 1;}');if(f()!==2)throw 3;",
    ],
    [
      "retains the outer function across a skipped block",
      "eval('if(false){function f(){return 2;}}function f(){return 1;}');if(f()!==1)throw 1;",
    ],
    [
      "allocates a fresh function each time a declarations-only eval runs",
      "var prev;for(var i=0;i<2;i++){eval('var x;function f(){}');if(f===prev)throw 1;prev=f;}",
    ],
    [
      "keeps the last direct function and its decoded name and descriptor",
      String.raw`eval('function f(){} function \\u0066(x){return x;}');var d=Object.getOwnPropertyDescriptor(this,'f');` +
        "if(f(3)!==3||f.name!=='f'||f.length!==1||!d.configurable||!d.enumerable||!d.writable||d.value!==f)throw 1;",
    ],
    [
      "reads a replaced global through a saved function from the same eval",
      "eval('var saved=f;{function f(){return 2;}}function f(){return f;}');if(saved()!==f)throw 1;",
    ],
    ["reads the same value through the global object", "eval('var f=7');if(this.f!==7)throw 1;"],
    [
      "creates a configurable, enumerable, writable own data property",
      "eval('var f=7');var d=Object.getOwnPropertyDescriptor(this,'f'); if(!d.configurable || !d.enumerable || !d.writable || d.value!==7)throw 1;",
    ],
    [
      "keeps strict eval declarations private",
      "eval('\"use strict\";{function f(){}}');if(typeof f!=='undefined')throw 1;",
    ],
    [
      "compares typeof before and after instantiation",
      "if(typeof f!=='undefined')throw 1;eval('var f=11');if(typeof f!=='number')throw 2;",
    ],
  ])(
    "%s",
    async (_label, source) => {
      expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
      expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
    },
    30000,
  );
  it.each([
    ["a shadowing Script binding", "var eval=function(){};(0,eval)('var f=1');"],
    ["a caller activation", "function caller(){(0,eval)('var f=1');}"],
    ["a side effect in the comma receiver", "var n=0;(n++,eval)('var f=1');"],
    ["a computed source", "var s='1';(0,eval)('var f='+s);"],
    ["a strict caller whose mode indirect eval must not inherit", "'use strict';(0,eval)('var f=1');"],
    ["an indirect eval with an observed completion", "var out=(0,eval)('var f=1;37');"],
  ])("keeps %s outside global declaration lowering", (_label, source) => {
    expect(literalDynamicCodeTexts("test.js", source, true)).toEqual([]);
  });

  it.each([
    [
      "replaced indirect eval",
      "Object.defineProperty(this,'eval',{value:function(){}});(0,eval)('var f=1');",
      "global eval is not pristine",
    ],
    [
      "a nonextensible global",
      "Object.preventExtensions(this);try{eval('var f');throw 1}catch(e){if(!(e instanceof TypeError))throw 2;}",
      "unmodelled binding",
    ],
    [
      "a replaced global eval",
      "var m=0;Object.defineProperty(this,'eval',{value:function(){m=1;}});eval('var f');if(m!==1)throw 1;",
      "global eval is not pristine",
    ],
    [
      "an accessor on the global object",
      "Object.defineProperty(this,'f',{get:function(){return 2;}});eval('var f');if(f!==2)throw 1;",
      "unmodelled binding",
    ],
    [
      "a mutation of the function used to inspect the global object",
      "Object.getOwnPropertyDescriptor=function(o,k){o.f=19;};eval('var f=7');Object.getOwnPropertyDescriptor(this,'f');if(f!==19)throw 1;",
      "global eval is not pristine",
    ],
    [
      "a pre-existing nonconfigurable function target",
      "Object.defineProperty(this,'f',{value:42});try{eval('function f(){}');throw 1}" +
        "catch(e){if(!(e instanceof TypeError)||f!==42)throw 2;}",
      "unmodelled binding",
    ],
    [
      "a configurable accessor as a function declaration target",
      "Object.defineProperty(this,'f',{set:function(){throw 1;},configurable:true});" +
        "eval('function f(){}');if(typeof f!=='function')throw 2;",
      "unmodelled binding",
    ],
    [
      "an inherited property",
      "Object.defineProperty(Object.prototype,'f',{value:42,configurable:true});eval('var f');if(f!==undefined)throw 1;",
      "unmodelled binding",
    ],
  ])(
    "refuses %s before lowering",
    async (_label, source, reason) => {
      expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
      expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toContain(reason);
    },
    30000,
  );
});
