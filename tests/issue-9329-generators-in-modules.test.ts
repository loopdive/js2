// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9329) A top-level generator of a module has its function object, whatever the program reads of it. */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { compileMulti } from "../src/index.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { printedBy } from "./helpers/prepared-stdout.js";

const checksItself = preparedValidationEnabled();
beforeAll(() => setPreparedValidation(false));
afterAll(() => setPreparedValidation(checksItself));

async function printed(files: Record<string, string>): Promise<string> {
  const result = await compileMulti(files, "main.js", { ir: true, target: "standalone" });
  expect(result.errors).toEqual([]);
  return printedBy(result.binary);
}

describe("#9329 generators in modules", { timeout: 180_000 }, () => {
  it("runs one of a single module and one that another module exports", async () => {
    expect(
      await printed({
        "main.js": `import unnamed, { count } from "./other.js";
          function* own() { yield* count(1); }
          const running = count(3);
          console.log([...own()].length, running.next().value, running.next("a").value, unnamed().next().value);
          console.log(Object.getPrototypeOf(running) === count.prototype, count.name, unnamed.name);`,
        "other.js": `export function* count(n) { const sent = yield n; yield sent + arguments.length; }
          export default function* () { yield 7; }`,
      }),
    ).toBe("2 3 a1 7\ntrue count default\n");
  });

  it("does the same for async functions and generators read as values, which are no constructors", async () => {
    expect(
      await printed({
        "main.js": `export {};
          async function add(x) { return x + 1; }
          async function* each() { yield 5; }
          function* none() {}
          for (const f of [add, each, none]) try { new f(); } catch (e) { console.log(e instanceof TypeError, "prototype" in f); }
          (async () => { for await (const x of each()) console.log(await [add][0](x)); })();`,
      }),
    ).toBe("true false\ntrue true\ntrue true\n6\n");
  });
});
