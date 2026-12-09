// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

describe("#7935 a global-code literal eval site by any spelling of its callee and its text", () => {
  it.each([
    ["an indirect eval publishes its block function", "(0, eval)('{function f(){return 37;}}');if(f()!==37)throw 1;"],
    ["an indirect eval declares a var", "(0,eval)('var f=7');if(f!==7||this.f!==7)throw 1;"],
    [
      "an indirect eval keeps a lexical-only block function private",
      "var f=19;(0, eval)('let f=4;{if(f()!==2)throw 1;function f(){return 2;}}if(f!==4)throw 2;');if(f!==19)throw 3;",
    ],
    ["an indirect eval runs a text that declares nothing", "var n=1;(0, eval)('if(n!==1)throw 1;');"],
    ["an indirect eval returns its completion value", "if((0, eval)('1+1')!==2)throw 1;"],
    [
      "an indirect eval does not inherit the Script's strictness",
      "'use strict';(0, eval)('{function f(){return 2;}}');if(f()!==2)throw 1;",
    ],
    [
      "a direct eval inherits the Script's strictness",
      "'use strict';eval('{function f(){return 2;}}');if(typeof f!=='undefined')throw 1;",
    ],
    ["a parenthesized callee is still a direct eval", "(eval)('{function f(){return 3;}}');if(f()!==3)throw 1;"],
    [
      "a text of added string literals",
      "eval('switch(1){' + ' case 1:' + ' function f(){return 5;}' + '}');if(f()!==5)throw 1;",
    ],
    ["an indirect eval of added string literals, in parentheses", "(0, eval)(('var f' + '=') + '9');if(f!==9)throw 1;"],
    [
      "an indirect call of a bound eval is an ordinary call",
      "var n=0;(function(eval){(0, eval)('n=1');})(function(){n=2;});if(n!==2)throw 1;",
    ],
  ])(
    "%s",
    async (_label, source) => {
      expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
      expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
    },
    30_000,
  );

  it("runs the indirect eval's text, not a stand-in", async () => {
    const source = "(0, eval)('{function f(){return 37;}}');if(f()!==38)throw 1;";
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).toThrow();
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("threw");
  }, 30_000);

  it.each([
    [
      "an indirect eval of a replaced global eval",
      "var m=0;Object.defineProperty(this,'eval',{value:function(){m=1;}});(0, eval)('{function f(){}}');if(m!==1)throw 1;",
      "global eval is not pristine",
    ],
    ["a comma callee that is not exactly (0, eval)", "(1, eval)('{function f(){}}');", '"eval" is not in scope'],
    ["a text added to a computed string", "var s='';eval('{function f(){}}' + s);", "no eval provider"],
    ["an indirect eval under with", "with({}){(0, eval)('{function f(){}}');}", "with"],
  ])(
    "refuses %s before execution",
    async (_label, source, refusal) => {
      expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toContain(refusal);
    },
    30_000,
  );
});
