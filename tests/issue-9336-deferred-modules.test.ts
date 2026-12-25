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

  it("leaves a startup module its turn, and aborts at a use before that", async () => {
    await modulesPrint(
      {
        "late.mjs": `console.log("late runs"); export const x = 1;`,
        "waiting.mjs": `import "./late.mjs"; import "./first.mjs"; export const y = 1;`,
        "first.mjs": `
          import defer * as ns from "./late.mjs";
          import defer * as waiting from "./waiting.mjs";
          export const late = () => ns.x;
          try { waiting.y; } catch (error) { console.log(error instanceof TypeError); }
        `,
        "entry.mjs": `import { late } from "./first.mjs"; import "./late.mjs"; console.log(String(late()));`,
      },
      ["true", "late runs", "1"],
      ["startupModuleBeforeItsTurn"],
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

describe("#9336 the added module", () => {
  it("does not hide the error of a deferred import with a default one", async () => {
    const importableModules = { "dep.mjs": `export default 1; export const x = 1;` };
    const entry = `import defer x, * as ns from "./dep.mjs";`;
    const { errors } = await compileAfterRpc(entry, { ...runnerOptions(), importableModules });
    expect(errors.map(({ message }) => message).join()).toContain("A deferred import takes a namespace only");
  });

  it("cannot wait for a module that awaits (#9209), which is refused by name", async () => {
    const entry = `import defer * as ns from "./dep.mjs"; console.log(String(ns.x));`;
    const files = { "dep.mjs": `export const x = await 1;`, "entry.mjs": entry };
    expect(await modulesRefusal(files)).toContain("a module awaits in a program that defers one");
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
