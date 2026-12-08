// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

describe("global eval block declarations with a lexical-only binding", () => {
  it.each([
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
