// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each(["{function f(){}}", "switch(1){case 1: function f(){} }", "switch(1){default: function f(){} }"])(
  "keeps explicitly strict indirect declarations private for %s",
  async (body) => {
    const source = '"use strict";var f=17;(0,eval)(' + JSON.stringify('"use strict";' + body) + ");if(f!==17) throw 1;";
    expect(() => runInNewContext(source)).not.toThrow();
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  60000,
);
it.each(["{function f(){}}", '0;"use strict";{function f(){}}', '"use\\x20strict";{function f(){}}'])(
  "does not confer caller strictness on %s",
  (body) => {
    const source = '"use strict";(0,eval)(' + JSON.stringify(body) + ');if(typeof f!=="function") throw 1;';
    expect(() => runInNewContext(source)).not.toThrow();
    expect(literalDynamicCodeTexts("test.js", source, true)).toEqual([]);
  },
);
