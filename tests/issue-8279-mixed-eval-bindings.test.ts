// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { preparedScriptRefusal, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

it.each([
  [
    "a top-level lexical retains its value across an executed cancelled declaration",
    'eval("let local=123; if(local!==123)throw 1; if(true) function local(){} else function shared(){} if(local!==123)throw 2;"); if(typeof local!=="undefined" || shared!==undefined)throw 3;',
  ],
  [
    "a private lexical never overwrites an existing global of the same name",
    'var local=17;eval("{let local=4; if(true) function local(){} else function shared(){} if(local!==4)throw 1; }");if(local!==17 || shared!==undefined)throw 2;',
  ],
  [
    "a cancelled declaration executes while the other binding stays undefined",
    'eval("{let local=4; if(true) function local(){} else function shared(){} }"); if(typeof local!=="undefined" || shared!==undefined)throw 1;',
  ],
  [
    "an indirect eval publishes the executed declaration and leaves the other name unresolved",
    '(0,eval)("{let local=4; if(false) function local(){} else function shared(){return 7;} }"); if(shared()!==7 || typeof local!=="undefined")throw 1;',
  ],
  [
    "the surrounding lexical survives an eligible function in the other branch",
    'var local=17;eval("{let local=4; if(true) function shared(){return 3;} else function local(){} }");if(local!==17 || shared()!==3)throw 1;',
  ],
])(
  "%s",
  async (_label, source) => {
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
  },
  90000,
);

it("does not satisfy an incorrect publication assertion", async () => {
  const source =
    'eval("{let local=4;if(false) function local(){} else function shared(){return 3;} }");if(shared()!==4)throw 1;';
  expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).toThrow();
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("threw");
}, 90000);

it.each([
  'eval("{local;let local=1;if(true) function local(){} else function shared(){} }");',
  'eval("{let local=1;if(true) function local(){} else function shared(){return local;} }");',
  'eval("{let local=1;{function local(){}}}{function local(){}}");',
])(
  "refuses unsupported lifetime or overlapping names in %s",
  async (source) => {
    expect(await preparedScriptRefusal(source, "test.js", TEST262_SCRIPT)).toContain("no eval provider");
  },
  90000,
);
