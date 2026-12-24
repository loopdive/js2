// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8972 — two losses the protected test262 lane found: `v instanceof C` beside a Symbol and an operation that copies
// properties, and `await` as a label in a module.
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseUserSource } from "../src/checker/parse-user-source.js";
import { detectEarlyErrors } from "../src/compiler/early-errors/index.js";
import { ts } from "../src/ts-api.js";
import { agreesWithNode, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 600_000;

describe("instanceof where the realm holds Function.prototype[@@hasInstance] for a query of all own keys", () => {
  // A copy of a literal the source spells reaches no row of the realm: `id` hides where the value comes from.
  const CHECKS = `function id(x) { return x; }
function C() {}
var Bound = C.bind(null);
var own = { [Symbol.for("other")]: 1 };
var out = [new C() instanceof C, new C() instanceof Bound, own instanceof C, Symbol("s") instanceof C].join();`;
  const COPIES = {
    "an object rest of a Symbol": `var rest; ({ ...rest } = Symbol("foo")); if (!(rest instanceof Object)) throw 1;`,
    "an object spread": `var copy = { ...id({ a: 1 }) }; if (!(copy instanceof Object)) throw 1;`,
    "Object.assign called": `Object.assign({}, id({ a: 1 }));`,
    "Object.assign as a value": `var assign = Object.assign; assign({}, { a: 1 });`,
  };
  for (const [name, copy] of Object.entries(COPIES))
    it(name, () => agreesWithNode(`${copy}\n${CHECKS}`, true, runnerOptions()), SLOW);

  // Node lacks the keyed combinators.
  const KEYED = {
    "a keyed Promise combinator called": `Promise.allKeyed(id({ a: 1 }));`,
    "a destructured keyed Promise combinator": `var { allSettledKeyed: settle } = Promise; settle.call(Promise, id({ a: 1 }));`,
  };
  for (const [name, call] of Object.entries(KEYED))
    it(
      name,
      async () => {
        const source = `${call}\n${CHECKS}\nif (out !== "true,true,false,false") throw 1;`;
        expect(await runPrepared(source, runnerOptions())).toBe("returned");
      },
      SLOW,
    );
});

describe("await as a label", () => {
  /** The early errors of `source` under a Module or a Script goal. */
  const earlyErrors = (source: string, moduleGoal: boolean): string[] => {
    const file = parseUserSource(
      "t.js",
      source,
      {
        languageVersion: ts.ScriptTarget.Latest,
        setExternalModuleIndicator: (parsed) => {
          if (moduleGoal) Object.assign(parsed, { externalModuleIndicator: true });
        },
      },
      true,
      ts.ScriptKind.JS,
    );
    return detectEarlyErrors(file, moduleGoal ? { moduleGoal } : { scriptGoal: true }).map(({ message }) => message);
  };

  it("is a SyntaxError in a module and in an async function", () => {
    expect(earlyErrors("f();\nawait: 1;", true)).not.toEqual([]);
    expect(earlyErrors("async function f() { await: 1; }", false)).not.toEqual([]);
  });
  it("is a label in a script, and a module's await of a value stays one", () => {
    expect(earlyErrors("await: 1;", false)).toEqual([]);
    expect(earlyErrors("await 1; await {}; await /x/;", true)).toEqual([]);
  });
});
