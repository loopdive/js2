// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9336) `import defer * as ns` and what `import.defer()` answers, on the strict Prepared entry. Node 25 has neither,
// so the expected lines are written out.
import { describe, expect, it } from "vitest";
import { hasPinnedNamespaceSelfModuleImport } from "../scripts/test262-fixture-graph.mjs";
import { compileAfterRpc, compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { modulesPrint, modulesRefusal, scriptPrints } from "./helpers/prepared-module-agreement.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";

/** Prints texts: a value of no known type compiles the console library, which takes long. */
const SHOW = `const show = (...values) => console.log(values.map(String).join(" "));`;

const DEPENDENCY = `export const x = 1; export let then = 2;`;

/** Each of `uses` of a deferred namespace `ns`, twice, in a program of one module for each, and whether the module ran. */
async function evaluatesAt(uses: readonly string[], evaluated: boolean): Promise<void> {
  const files: Record<string, string> = {};
  const entry = uses.map((use, index) => {
    files[`dep${index}.mjs`] = `console.log("dep ${index} runs"); ${DEPENDENCY}`;
    return `
      import defer * as ns${index} from "./dep${index}.mjs";
      { const ns = ns${index}; ${use}; ${use}; console.log("used ${index}"); }
    `;
  });
  const lines = uses.flatMap((_use, index) => [...(evaluated ? [`dep ${index} runs`] : []), `used ${index}`]);
  await modulesPrint({ ...files, "entry.mjs": entry.join("") }, lines);
}

describe("#9336 import defer", () => {
  it("evaluates the module once, at the first use that asks for its exports", async () => {
    await evaluatesAt(
      [
        `ns.x`,
        `ns.missing`,
        `"x" in ns`,
        `Object.keys(ns)`,
        `Object.getOwnPropertyDescriptor(ns, "missing")`,
        `Reflect.deleteProperty(ns, "missing")`,
        `Reflect.defineProperty(ns, "x", { value: 1 })`,
      ],
      true,
    );
  });

  it("does not evaluate it at a use that asks for none", async () => {
    await evaluatesAt(
      [
        `ns.then`,
        `ns[Symbol.toStringTag]; Symbol.iterator in ns`,
        `Reflect.set(ns, "x", 2)`,
        `typeof ns; Object.getPrototypeOf(ns); Object.isExtensible(ns)`,
      ],
      false,
    );
  });

  it("answers the namespace's own names, without `then`, and the values the module has", async () => {
    await modulesPrint(
      {
        "dep.mjs": `export let x = 1; export const add = () => { x++; }; export let then = 2;`,
        "entry.mjs": `
          import defer * as ns from "./dep.mjs";
          Object.prototype.getPrototypeOf = () => { throw "a trap of the program"; };
          console.log(Reflect.ownKeys(ns).map(String).join());
          ${SHOW} show(ns[Symbol.toStringTag], Object.getPrototypeOf(ns) === null, Object.isExtensible(ns));
          ns.add();
          const { value, writable, enumerable, configurable } = Object.getOwnPropertyDescriptor(ns, "x");
          show(value, writable, enumerable, configurable);
        `,
      },
      ["add,x,Symbol(Symbol.toStringTag)", "Deferred Module true false", "2 true true false"],
    );
  });

  it("evaluates what the module requests first, and leaves out what startup ran", async () => {
    await modulesPrint(
      {
        "early.mjs": `console.log("early runs");`,
        "late.mjs": `console.log("late runs"); export const y = 3;`,
        "dep.mjs": `import "./early.mjs"; import { y } from "./late.mjs"; console.log("dep runs"); export { y };`,
        "entry.mjs": `
          import defer * as ns from "./dep.mjs";
          import "./early.mjs";
          console.log("entry runs");
          console.log(String(ns.y));
        `,
      },
      ["early runs", "entry runs", "late runs", "dep runs", "3"],
    );
  });

  it("evaluates a startup module at a use before its turn, unless it has begun", async () => {
    await modulesPrint(
      {
        "late.mjs": `console.log("late runs"); export const x = 1;`,
        "waiting.mjs": `import "./late.mjs"; import "./first.mjs"; export const y = 1;`,
        "first.mjs": `
          import defer * as ns from "./late.mjs";
          import defer * as waiting from "./waiting.mjs";
          try { waiting.y; } catch (error) { console.log(error instanceof TypeError); }
          console.log(String(ns.x));
        `,
        "entry.mjs": `import "./first.mjs"; import "./late.mjs"; console.log("entry runs");`,
      },
      ["true", "late runs", "1", "entry runs"],
    );
  });

  it("is one object in every module, and another than the module's namespace", async () => {
    await modulesPrint(
      {
        "dep.mjs": `export const x = 1;`,
        "other.mjs": `import defer * as ns from "./dep.mjs"; export { ns };`,
        "entry.mjs": `
          import * as eager from "./dep.mjs";
          import defer * as ns from "./dep.mjs";
          import { ns as other } from "./other.mjs";
          ${SHOW} show(ns === other, ns === eager, ns.x);
          show((await import.defer("./dep.mjs")) === ns);
        `,
      },
      ["true false 1", "true"],
    );
  });

  it("throws the module's error at every use", async () => {
    await modulesPrint(
      {
        "dep.mjs": `console.log("dep runs"); throw { a: 1 }; export {};`,
        "entry.mjs": `
          import defer * as ns from "./dep.mjs";
          const thrown = [];
          for (let i = 0; i < 2; i++) try { ns.x; } catch (error) { thrown.push(error); }
          await import("./dep.mjs").catch((error) => thrown.push(error));
          ${SHOW} show(thrown.length, thrown[0].a, thrown.every((error) => error === thrown[0]));
        `,
      },
      ["dep runs", "3 1 true"],
    );
  });

  it("throws a TypeError where the module is still being evaluated", async () => {
    await modulesPrint(
      {
        "dep.mjs": `
          import defer * as self from "./dep.mjs";
          try { self.x; } catch (error) { console.log(error instanceof TypeError); }
          export const x = 1;
        `,
        "entry.mjs": `
          import defer * as entry from "./entry.mjs";
          import defer * as ns from "./dep.mjs";
          try { entry.y; } catch (error) { console.log(error instanceof TypeError); }
          console.log(String(ns.x));
          export const y = 1;
        `,
      },
      ["true", "true", "1"],
    );
  });

  it("keeps the lines of the program where they are", async () => {
    const files = {
      "dep.mjs": `export const x = 1;`,
      "entry.mjs": `import defer\n* as ns\nfrom "./dep.mjs";\nns.x; let x; let x;`,
    };
    const result = await compileMultiAfterRpc(files, "entry.mjs", { ...runnerOptions(), moduleGoal: true });
    expect(result.errors.map(({ line }) => line)).toContain(4);
  });

  it("links the deferred module before anything runs", async () => {
    const files = { "dep.mjs": `import { none } from "./x.mjs"; none;`, "x.mjs": `export {};` };
    const entry = `import defer * as ns from "./dep.mjs"; ns;`;
    expect(await modulesRefusal({ ...files, "entry.mjs": entry })).toContain("none");
  });
});

describe("#9336 import.defer()", () => {
  it("answers the deferred namespace object in a Script, which has not run the module", async () => {
    await scriptPrints(
      `
        const name = "./dep.mjs";
        import.defer(name).then((ns) => {
          console.log("loaded");
          console.log(String(ns.x));
          return import("./dep.mjs");
        }).then((ns) => console.log(String(ns.x)));
        console.log("script ends");
      `,
      { "dep.mjs": `console.log("dep runs"); export const x = 1;` },
      ["script ends", "loaded", "dep runs", "1", "1", ""].join("\n"),
    );
  });

  it("finds its module in a `with` body", async () => {
    await scriptPrints(
      `let promise; with ({}) { promise = import.defer("./dep.mjs"); } promise.then((ns) => console.log(String(ns.x)));`,
      { "dep.mjs": `export const x = 1;` },
      "1\n",
    );
  });
});

describe("#9542 a deferred module that awaits", () => {
  const FILES = {
    "tla.mjs": `console.log("tla starts"); await 0; console.log("tla ends"); export const y = 2;`,
    "dep.mjs": `import { y } from "./tla.mjs"; console.log("dep runs"); export const x = y;`,
  };

  it("runs before the module that defers it, and what requests it at the first use", async () => {
    await modulesPrint(
      {
        ...FILES,
        "entry.mjs": `import defer * as ns from "./dep.mjs"; console.log("entry runs"); console.log(String(ns.x));`,
      },
      ["tla starts", "tla ends", "entry runs", "dep runs", "2"],
    );
  });

  it("runs at import.defer(), whose promise waits for it", async () => {
    await modulesPrint(
      {
        ...FILES,
        "entry.mjs": `
          console.log("entry runs");
          const ns = await import.defer("./dep.mjs");
          console.log("loaded");
          console.log(String(ns.x));
        `,
      },
      ["entry runs", "tla starts", "tla ends", "loaded", "dep runs", "2"],
    );
  });

  it("throws a TypeError at a use while it waits", async () => {
    await modulesPrint(
      {
        "tla.mjs": `
          import defer * as self from "./tla.mjs";
          const use = () => { try { self.y; } catch (error) { console.log(error instanceof TypeError); } };
          use();
          await 0;
          use();
          export const y = 1;
        `,
        "entry.mjs": `import defer * as ns from "./tla.mjs"; console.log(String(ns.y));`,
      },
      ["true", "true", "1"],
    );
  });
});

describe("#9542 where the run time decides", () => {
  it("throws the error of a module below the deferred one at every use", async () => {
    await modulesPrint(
      {
        "fails.mjs": `throw "boom"; export {};`,
        "dep.mjs": `import "./fails.mjs"; export const x = 1;`,
        "entry.mjs": `
          import defer * as ns from "./dep.mjs";
          for (let i = 0; i < 2; i++) try { ns.x; } catch (error) { console.log(String(error)); }
        `,
      },
      ["boom", "boom"],
    );
  });

  it("throws a TypeError where a deferred import closes the cycle of an evaluated module", async () => {
    await modulesPrint(
      {
        "done.mjs": `import defer * as a from "./tla.mjs"; export const x = 1; export const use = () => a;`,
        "tla.mjs": `import "./done.mjs"; import defer * as ns from "./done.mjs"; await 0;
          try { ns.x; } catch (error) { console.log(error instanceof TypeError); }`,
        "entry.mjs": `import "./tla.mjs";`,
      },
      ["true"],
    );
  });

  it("evaluates what awaits below a deferred import from wherever the program enters the cycle", async () => {
    await modulesPrint(
      {
        "tla.mjs": `
          import defer * as z from "./z.mjs"; import "./q.mjs";
          await 0; console.log("tla runs"); export const y = 1;
        `,
        "z.mjs": `export {};`,
        "q.mjs": `import defer * as tla from "./tla.mjs"; console.log("q runs"); export const use = () => tla.y;`,
        "entry.mjs": `const { use } = await import("./q.mjs"); console.log(String(use()));`,
      },
      ["tla runs", "q runs", "1"],
    );
  });

  it("throws a TypeError where a module behind another deferred import is being evaluated", async () => {
    await modulesPrint(
      {
        "m.mjs": `import defer * as x from "./x.mjs"; export const foo = 1;`,
        "x.mjs": `
          import defer * as m from "./m.mjs";
          try { m.foo; } catch (error) { console.log(error instanceof TypeError); }
        `,
        "entry.mjs": `import "./x.mjs";`,
      },
      ["true"],
    );
  });

  it("throws a TypeError where the cycle of an evaluated module below is still being evaluated", async () => {
    await modulesPrint(
      {
        "m.mjs": `import "./r.mjs"; export const k = 1;`,
        "r.mjs": `import "./m.mjs"; import "./tla.mjs";`,
        "d.mjs": `import "./m.mjs"; console.log("d runs"); export const x = 1;`,
        "tla.mjs": `
          import defer * as ns from "./d.mjs";
          await 0;
          try { ns.x; } catch (error) { console.log(error instanceof TypeError); }
        `,
        "entry.mjs": `import "./r.mjs";`,
      },
      ["true"],
    );
  });

  it("starts all that import.defer() waits for before it waits", async () => {
    await modulesPrint(
      {
        "a.mjs": `console.log("a0"); await 0; console.log("a1");`,
        "b.mjs": `console.log("b0"); await 0; console.log("b1");`,
        "d.mjs": `import "./a.mjs"; import "./b.mjs"; export const x = 1;`,
        "entry.mjs": `const ns = await import.defer("./d.mjs"); console.log(String(ns.x));`,
      },
      ["a0", "b0", "a1", "b1", "1"],
    );
  });

  it("rejects import.defer() of a module that awaits and has failed", async () => {
    await modulesPrint(
      {
        "tla.mjs": `await 0; throw "boom"; export {};`,
        "entry.mjs": `
          for (let i = 0; i < 2; i++) await import.defer("./tla.mjs").catch((error) => console.log(String(error)));
        `,
      },
      ["boom", "boom"],
    );
  });
});

describe("#9336 the added module", () => {
  it("does not hide the error of a deferred import with a default one", async () => {
    const importableModules = { "dep.mjs": `export default 1; export const x = 1;` };
    const entry = `import defer x, * as ns from "./dep.mjs";`;
    const { errors } = await compileAfterRpc(entry, { ...runnerOptions(), importableModules });
    expect(errors.map(({ message }) => message).join()).toContain("A deferred import takes a namespace only");
  });

  it("alone may write import.evaluate()", async () => {
    const { errors } = await compileAfterRpc(`import.evaluate("./dep.mjs");`, { ...runnerOptions(), moduleGoal: true });
    expect(errors.map(({ message }) => message).join()).toContain("evaluate");
  });

  it("has a name no source of the program may have", async () => {
    const files = { "js2-deferred-modules.js": `export {};`, "entry.mjs": `import "./js2-deferred-modules.js";` };
    await expect(modulesRefusal(files)).rejects.toThrow("reserved for deferred modules");
  });
});

it("#9336 a test that defers itself compiles as its own graph", () => {
  const entry = "./language/import/import-defer/errors/self.js";
  expect(hasPinnedNamespaceSelfModuleImport(entry, `import defer * as self from "./self.js";`)).toBe(true);
  expect(hasPinnedNamespaceSelfModuleImport(entry, `import defer * as other from "./other.js";`)).toBe(false);
});
