// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

describe("Script global properties across literal eval", () => {
  it.each([
    ["reads the entry's binding through the eval global object", "var x = 7; if (eval('this.x') !== 7) throw 1;"],
    [
      "resolves the bare eval name to the observed entry property",
      "var x = 7; if(this.x !== 7 || eval('x') !== 7) throw 1;",
    ],
    [
      "preserves the Script var's descriptor after a write from eval",
      "var x = 7; eval('this.x=12'); if(x !== 12 || delete this.x || this.x !== 12) throw 1;",
    ],
    [
      "keeps a local parameter separate from the shared Script binding",
      "var x = 7; function local(x){return x;} if (eval('this.x') !== 7 || local(8) !== 8) throw 1;",
    ],
  ])(
    "%s",
    async (_label, source) => {
      expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
      expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
    },
    30_000,
  );

  it("refuses a discarded call after replacement of the realm eval", async () => {
    const source = `var x = 7;
      Object.defineProperty(this, 'eval', {value: function(){x = 9;}, configurable: true});
      eval('this.x=12'); if(x !== 9) throw 1;`;
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
    expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toContain("global eval is not pristine");
  }, 30_000);
});
