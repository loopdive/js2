// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

describe("global EvalDeclarationInstantiation", () => {
  it.each([
    ["creates an uninitialized eval var at the call", "eval('var f');f;"],
    ["assigns an ordinary var initializer", "eval('var f=37');if(f!==37)throw 1;"],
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
    [
      "a nonextensible global",
      "Object.preventExtensions(this);try{eval('var f');throw 1}catch(e){if(!(e instanceof TypeError))throw 2;}",
      "unmodelled binding",
    ],
    [
      "an enclosing lexical declaration",
      "let f=14; try{eval('var f');throw 1}catch(e){if(!(e instanceof SyntaxError))throw 2;}",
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
