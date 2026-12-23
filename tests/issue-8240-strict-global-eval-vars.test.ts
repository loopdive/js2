// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each([
  '"use strict";var x=9,y=3,out;eval("var x=y+2;out=x;");if(x!==9||out!==5)throw 1;',
  "var x=9,out;eval('\"use strict\";out=x;var x=1;');if(out!==undefined||x!==9)throw 1;",
  '"use strict";var out=0,empty;for(var i=0;i<3;i++){eval("var x;out=out+(x===empty);x=1;");}if(out!==3)throw 1;',
  '"use strict";var a=1,b=2,out;eval("var\\u2028x=a+b;out=x;// end");if(out!==3)throw 1;',
])(
  "isolates eval vars and preserves outer writes in %s",
  async (source) => {
    expect(() => runInNewContext(source)).not.toThrow();
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  60000,
);

it.each([
  'var x=1;function f(y){"use strict";eval("var x=y;x=x+1");}',
  '"use strict";var y=1;{let y=2;eval("var x=y;y=x");}',
  '"use strict";eval("var x=this;");',
  '"use strict";eval("var x=arguments;");',
  '"use strict";eval("var x=missing;");',
  '"use strict";eval("var x=1;eval(x);");',
  '"use strict";var v=eval("var x=1;x;");',
  'var x=1;eval("var x=2;x=x+1");',
])("does not use a private Script activation in %s", (source) => {
  expect(literalDynamicCodeTexts("test.js", source, true).some((row) => row.kind === "lexical-block-eval")).toBe(false);
});
