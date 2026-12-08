// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { constants, runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { TEST262_SCRIPT, runPreparedScript } from "./helpers/prepared-script-run.js";

describe("#7609 observed Script var properties", () => {
  const cases = [
    [
      "instantiates a single descriptor and shares writes with bare bindings",
      `if (!('x' in this) || this.x !== undefined) throw 1;
       var x = 1;
       var x;
       function read() { return x; }
       this.x = 2;
       if (read() !== 2) throw 2;
       x = 3;
       if (this.x !== 3) throw 3;
       var d = Object.getOwnPropertyDescriptor(this, 'x');
       if (d.value !== 3 || !d.writable || !d.enumerable || d.configurable || delete this.x) throw 4;`,
    ],
    [
      "reloads the property before calling a mutable binding",
      `var f = function () { return 'first'; };
       var g = this;
       if (this.f !== f) throw 1;
       g.f = function () { return 'next'; };
       if (f() !== 'next') throw 2;`,
    ],
    [
      "keeps update order and the shadowed local's independent storage",
      `'use strict';
       var x = 1;
       function local() { var x = 3; return x++; }
       if (local() !== 3) throw 1;
       x += 3;
       if (this.x++ !== 4 || ++x !== 6 || this.x !== 6) throw 2;`,
    ],
  ] as const;

  it.each(cases)(
    "%s",
    async (_label, source) => {
      expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
      expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
    },
    30_000,
  );
});
