// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { compile, requiredPreparedFailure } from "../src/test262/test262-prepared-entry.js";

it.each([
  "var x=3;{let x=2;x=7;if(x!==7)throw 1;}if(x!==3)throw 2;",
  'let x=3;{const x="inner";if(x!=="inner")throw 1;}if(x!==3)throw 2;',
  "var x=3; {let x=2;{let x=1;if(x!==1)throw 1;}if(x!==2)throw 2;}if(x!==3)throw 3;",
  "(function(x){try{let x=2;if(x!==2)throw 1;}finally{if(x!==3)throw 2;}if(x!==3)throw 3;})(3);",
  "(function(x){for(var i=0;i<3;i++){let x=i;if(x!==i)throw 1;continue;}if(x!==3)throw 2;})(3);",
  "var x=1;var y=2;{let x=4;y=x;}if(x!==1||y!==4)throw 1;",
  "var x=3;{let x=1;throw x;}",
])(
  "keeps local storage separate for %s",
  async (source) => {
    let expected = "returned";
    try {
      runInNewContext(source);
    } catch {
      expected = "threw";
    }
    expect(await runPrepared(source, runnerOptions())).toBe(expected);
  },
  60000,
);

it.each(["var x=1; {let x=x;}", "var x=1;{typeof x;let x=1;}", "var x=1;{let x=1;let x=2;}"])(
  "never reads the outer value or silently accepts invalid code for %s",
  async (source) => {
    expect(() => runInNewContext(source)).toThrow();
    const result = await compile(source, runnerOptions());
    if (!requiredPreparedFailure(result)) expect(await runPrepared(source, runnerOptions())).toBe("threw");
  },
  60000,
);
