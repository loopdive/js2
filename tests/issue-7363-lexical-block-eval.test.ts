// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

describe("global eval block declarations with a lexical-only binding", () => {
  it.each([
    [
      "reads a lexical iteration value and keeps the nested block function local",
      "var box={sum:0};eval('for(let f of [2,3]){box.sum+=f;{function f(){return 7;}if(f()!==7)throw 1;}}');if(box.sum!==5 || typeof f!=='undefined')throw 2;",
    ],
    [
      "a switch clause initializes its lexical before a nested function shadows it",
      "(0,eval)('switch(1){case 1:let f=4;{function f(){}}if(f!==4)throw 1;}');if(typeof f!=='undefined')throw 2;",
    ],
    [
      "re-enters a block with its function installed before the declaration",
      "var f=19; var box={previous:null}; for(var i=0;i<2;i++){eval('let f=4; {if(f()!==2 || box.previous===f)throw 1; box.previous=f; function f(){return 2;}} if(f!==4)throw 2;');} if(this.f!==19 || delete this.f) throw 3;",
    ],
    [
      "uses inherited strictness without publishing a global",
      "'use strict'; var f=19; eval('{if(f()!==2)throw 1; function f(){return 2;}}'); if(f!==19)throw 2;",
    ],
    [
      "uses the eval body's own strictness",
      "var f=19; eval('\"use strict\"; {if(f()!==2)throw 1; function f(){return 2;}}'); if(f!==19)throw 2;",
    ],
    [
      "throws ReferenceError and reports typeof undefined outside strict eval",
      "eval('\"use strict\";{function f(){}}'); if(typeof f!=='undefined')throw 1; try{f;throw 2;}catch(e){if(!(e instanceof ReferenceError))throw 3;}",
    ],
    [
      "keeps the name absent in a function called before and after sloppy lexical eval",
      "function read(){try{f;throw 1;}catch(e){if(!(e instanceof ReferenceError))throw 2;}} read();eval('{let f=4;{function f(){}}}');read();",
    ],
    [
      "keeps an independently shadowed parameter outside eval",
      "eval('\"use strict\";{function f(){}}'); function read(f){return f;} if(read(19)!==19)throw 1;",
    ],
    [
      "keeps declarations from two independent eval environments private",
      "eval('\"use strict\";{function f(){return 1;}if(f()!==1)throw 1;}');eval('{let f=4;{function f(){}}}');if(typeof f!=='undefined')throw 2;",
    ],
  ])(
    "%s",
    async (_label, source) => {
      expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
      expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
    },
    30_000,
  );

  it("observes the value of the block function", async () => {
    const source = "eval('let f=4; {function f(){return 2;} if(f()!==3)throw 1;}');";
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).toThrow();
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("threw");
  }, 30_000);

  it.each([
    [
      "replaced global eval",
      "var m=0; Object.defineProperty(this,'eval',{value:function(){m=1;}}); eval('let f=4;{function f(){return 2;}}');if(m!==1)throw 1;",
      "global eval is not pristine",
    ],
    [
      "existing global accessor descriptor",
      "Object.defineProperty(this,'f',{get:function(){return 19;},configurable:false});eval('\"use strict\";{function f(){return 2;}if(f()!==2)throw 1;}');if(this.f!==19)throw 2;",
      "unmodelled global object observation",
    ],
    [
      "observed absence of a global property",
      "eval('\"use strict\";{function f(){}}');if('f' in this)throw 1;",
      "unmodelled global object observation",
    ],
    [
      "the iterable reads its own uninitialized binding",
      "eval('for(let f of f){{function f(){}}}');",
      "no eval provider",
    ],
    [
      "switch dispatch can skip a lexical declaration in an earlier clause",
      "eval('switch(1){case 0:let f=7;break;case 1:f;{function f(){}}}');",
      "no eval provider",
    ],
    ["read before lexical initialization", "eval('f; let f=4;{function f(){return 2;}}');", "no eval provider"],
    [
      "escaping lexical closure",
      "eval('let f=4;this.out=function(){return f;};{function f(){return 2;}}');",
      "no eval provider",
    ],
    [
      "eligible sloppy declaration with a strict function body",
      "eval('{function f(){\"use strict\";return 2;}}');if(f()!==2)throw 1;",
      "no eval provider",
    ],
  ])(
    "refuses %s before execution",
    async (_label, source, refusal) => {
      expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toContain(refusal);
    },
    30_000,
  );
});
