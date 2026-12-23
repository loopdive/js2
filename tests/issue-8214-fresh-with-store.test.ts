// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

describe("#8214 direct eval in a fresh object environment", () => {
  it.each([
    'this.x=3;var o={x:1};eval("with(o){x=2}");if(o.x!==2||this.x!==3)throw 1;',
    'this.x=3;var o={x:1,d:false};eval("with(o){d=delete x}");if(!o.d||"x" in o||this.x!==3)throw 1;',
    'var o={x:0};eval("with(o){x=function(){return 9}}");if(o.x()!==9)throw 1;',
  ])(
    "preserves the outer binding in %s",
    async (source) => {
      expect(literalDynamicCodeTexts("test.js", source, false)).toEqual([]);
      expect(literalDynamicCodeTexts("test.js", source, true)).toHaveLength(1);
      expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
      expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
    },
    30000,
  );
  it.each([
    "this.eval=function(){};var o={x:0};",
    'var o={x:0};this["eval"]=function(){};',
    'var o={x:0};Object.defineProperty(this,"eval",{value:function(){}});',
    "function change(){this.eval=function(){}}change();var o={x:0};",
    "var x=3;var o={};",
    "var o={get x(){return 1}};",
    "var o={x:1,[Symbol.unscopables]:{x:true}};",
    "var o={x:1};this.o={};",
    "var o={x:1};var o={};",
    "var o={x:1};delete o.x;",
    "var o={x:1};function f(){}f.prototype={};",
  ])("does not certify %s", (prefix) => {
    expect(literalDynamicCodeTexts("test.js", prefix + 'eval("with(o){x=2}");', true)).toEqual([]);
  });
  it.each(["x=delete y", "x=function(){return y}", "x=1;y=2", "x++", "x=(y=1)"])(
    "rejects unproved effects in %s",
    (body) => {
      expect(literalDynamicCodeTexts("test.js", `var o={x:1};eval("with(o){${body}}");`, true)).toEqual([]);
    },
  );
});
