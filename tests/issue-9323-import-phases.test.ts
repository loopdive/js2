// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9323) `import.source()` and `import.defer()` on the strict Prepared entry. Node 25 has neither for JavaScript
// modules, so the expected lines are written out.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import { computedFixtureSpecifiers, dynamicFixtureSpecifiers } from "../scripts/test262-fixture-graph.mjs";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { modulesPrint } from "./helpers/prepared-module-agreement.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

const REPORT = `const failed = (error) => console.log("failed " + error.name, error instanceof Error);`;

describe("#9323 import.source()", () => {
  it("rejects with a SyntaxError for a JavaScript module, without evaluating it", async () => {
    await modulesPrint(
      {
        "a.mjs": `console.log("a runs"); export const x = 1;`,
        "entry.mjs": `
          ${REPORT}
          const spelled = "./" + "a.mjs";
          import.source("./a.mjs").catch(failed)
            .then(() => import.source(spelled)).catch(failed)
            .then(() => import("./a.mjs")).then((ns) => console.log(String(ns.x)));
          console.log("entry ends");
        `,
      },
      ["entry ends", "failed SyntaxError true", "failed SyntaxError true", "a runs", "1"],
    );
  });
});

describe.each(["source", "defer"])("#9323 import.%s()", (phase) => {
  it("rejects with a TypeError for a module the program does not hold", async () => {
    await modulesPrint({ "entry.mjs": `${REPORT} import.${phase}("./none.mjs").catch(failed);` }, [
      "failed TypeError true",
    ]);
  });

  it("converts its specifier, whose error rejects the promise", async () => {
    await modulesPrint(
      {
        "entry.mjs": `
          const specifier = { toString() { console.log("converted"); throw "thrown"; } };
          const promise = import.${phase}(specifier);
          console.log("called");
          promise.catch((error) => console.log(String(error)));
        `,
      },
      ["converted", "called", "thrown"],
    );
  });

  it.each([
    [`import.${phase}`, "is only valid as a call"],
    [`typeof import.${phase}.x`, "is only valid as a call"],
    [`import.${phase}()`, "requires at least one argument"],
    [`import.${phase}("a", {}, "b")`, "takes at most two arguments"],
    [`import.${phase}(...["a"])`, "does not allow spread arguments"],
    [`import.${phase}("a")++`, "Invalid left-hand side"],
    [`import.${phase.replace("e", "\\u0065")}("a")`, "must not contain escaped characters"],
  ])("refuses %s", async (text, message) => {
    const { errors } = await compileAfterRpc(`() => { ${text}; };`, runnerOptions());
    expect(errors.map((error) => error.message).join("\n")).toContain(message);
  });

  it("is refused on the ordinary pipeline", async () => {
    const { success, errors } = await compile(`export function f(): any { return import.${phase}("./a.js"); }`);
    expect(success).toBe(false);
    expect(errors.map((error) => error.message).join("\n")).toContain(`import.${phase}(...) is not supported`);
  });

  it("names its fixtures to the test262 runner", () => {
    expect(dynamicFixtureSpecifiers(`import.${phase}('./a_FIXTURE.js')`)).toEqual(["./a_FIXTURE.js"]);
    expect(computedFixtureSpecifiers(`import.${phase}(s); s = './a_FIXTURE.js'`)).toEqual(["./a_FIXTURE.js"]);
  });
});
