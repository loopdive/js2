// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each([
  '"use strict"; let x; eval("var x;"); if(x!==undefined) throw 1;',
  "let x=2; eval(' \"use strict\"; var x=7;'); if(x!==2) throw 1;",
  'function f(){ "use strict"; var x=3; eval("var x=7;"); if(x!==3) throw 1; } f();',
  'function f(){ "use strict"; eval("function local(x){return x}"); if(typeof local!=="undefined")throw 1; } f();',
])(
  "isolates strict declarations in %s",
  async (source) => {
    expect(() => runInNewContext(source)).not.toThrow();
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  60000,
);

it.each([
  'function f(){ eval("var x=1;"); }',
  'function f(){ "use strict"; eval("var x=sideEffect();"); }',
  'function f(){ "use strict"; eval("var x=outer;"); }',
  'function f(){ "use strict"; return eval("var x=1;"); }',
  "function f(eval){ eval(' \"use strict\"; var x=1;'); }",
  'function f(){ "use strict"; eval("var arguments=1;"); }',
  'function f(){ "use strict"; eval("function g(a,a){}"); }',
])("never uses the fresh strict wrapper for %s", (source) => {
  expect(literalDynamicCodeTexts("test.js", source, true).some((row) => row.kind === "lexical-block-eval")).toBe(false);
});
