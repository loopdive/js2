// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9209) A module that others import awaits at its top level: the order against Node, and the graph's order by itself.
import { describe, expect, it } from "vitest";
import { asyncModuleGraph } from "../src/ir/modules/async-module-graph.js";
import { modulesFailAsInNode, modulesPrintAsNode, scriptPrintsAsNode } from "./helpers/prepared-module-agreement.js";

const TICKS = `const ticks = (name, count) => {
  let promise = Promise.resolve();
  for (let i = 0; i < count; i++) promise = promise.then(() => console.log("" + name + i));
};`;

describe("#9209 a module that awaits, imported by the entry", () => {
  it("runs before its importer, and beside a sibling that does not await", async () => {
    await modulesPrintAsNode({
      "slow.mjs": `console.log("slow starts"); await 0; await 0; console.log("slow ends"); export const s = "s";`,
      "sibling.mjs": `console.log("sibling"); export default function twice(x) { return x + x; }`,
      "user.mjs": `import { s } from "./slow.mjs"; console.log("user"); export const u = s + "u";`,
      "entry.mjs": `
        import { u } from "./user.mjs";
        import twice from "./sibling.mjs";
        ${TICKS}
        console.log("" + hoisted() + twice(u));
        ticks("entry", 2);
        function hoisted() { return typeof hoisted; }
      `,
    });
  });

  it("resumes the modules that wait in the order in which they started", async () => {
    await modulesPrintAsNode({
      "x.mjs": `${TICKS} ticks("t", 6); await 0; console.log("x");`,
      "b.mjs": `import "./x.mjs"; console.log("b starts"); await 0; console.log("b");`,
      "c.mjs": `import "./x.mjs"; console.log("c");`,
      "d.mjs": `import "./c.mjs"; import "./b.mjs"; console.log("d starts"); await 0; console.log("d");`,
      "entry.mjs": `import "./b.mjs"; import "./c.mjs"; import "./d.mjs"; console.log("entry"); await 0; console.log("end");`,
    });
  });

  it("ends the program with the error of a module the entry waits for", async () => {
    const leaf = `Promise.resolve().then(() => console.log("job")); await 0; throw new RangeError("leaf");`;
    await modulesFailAsInNode({
      "leaf.mjs": leaf,
      "user.mjs": `import "./leaf.mjs"; console.log("never");`,
      "entry.mjs": `import "./user.mjs"; console.log("never");`,
    });
    await modulesFailAsInNode({
      "slow.mjs": `await 0; console.log("slow");`,
      "leaf.mjs": `throw new RangeError("leaf");`,
      "entry.mjs": `import "./slow.mjs"; import "./leaf.mjs"; console.log("never");`,
    });
  });

  it("runs an entry that only imports", async () => {
    await modulesPrintAsNode({
      "a.mjs": `await 0; console.log("a");`,
      "entry.mjs": `import "./a.mjs";`,
    });
  });

  it("binds the functions of modules that import each other", async () => {
    await modulesPrintAsNode({
      "a.mjs": `import { b } from "./b.mjs"; export function a() { return "a"; } await 0; console.log("" + b());`,
      "b.mjs": `import { a } from "./a.mjs"; export function b() { return "b" + a(); } console.log("" + a()); await 0; console.log("b");`,
      "entry.mjs": `import { a } from "./a.mjs"; console.log("" + a.name + a());`,
    });
  });
});

describe("#9209 import() of a module that awaits", () => {
  it("answers once the module has completed, however often it is asked", async () => {
    await modulesPrintAsNode({
      "a.mjs": `console.log("a starts"); export let x = 1; await 0; x = 2; console.log("a ends");`,
      "entry.mjs": `
        const first = import("./a.mjs").then((ns) => console.log("first" + ns.x));
        const second = import("./a.mjs").then((ns) => console.log("second" + ns.x));
        await first; await second;
        console.log("" + (await import("./a.mjs")).x);
      `,
    });
  });

  it("works from a Script", async () => {
    await scriptPrintsAsNode(`import("./user.mjs").then((ns) => console.log("" + ns.u)); console.log("script");`, {
      "a.mjs": `await 0; export const a = "a";`,
      "user.mjs": `import { a } from "./a.mjs"; export const u = a + "u";`,
    });
  });

  it("rejects each importer with the one error, which stops what waits for it", async () => {
    await modulesPrintAsNode({
      "bad.mjs": `await 0; console.log("bad"); throw new RangeError("no");`,
      "user.mjs": `import "./bad.mjs"; console.log("never");`,
      "early.mjs": `throw new RangeError("early"); await 0;`,
      "entry.mjs": `
        const error = await import("./user.mjs").catch((error) => error);
        console.log("" + error.message);
        console.log("" + (await import("./bad.mjs").catch((again) => again === error)));
        console.log("" + (await import("./user.mjs").catch((again) => again === error)));
        console.log("" + (await import("./early.mjs").catch((early) => early.message)));
      `,
    });
  });

  it("enters a cycle by the module that is asked for", async () => {
    await modulesPrintAsNode({
      "a.mjs": `import "./b.mjs"; console.log("a");`,
      "b.mjs": `import "./a.mjs"; console.log("b");`,
      "slow.mjs": `await 0; console.log("slow");`,
      "entry.mjs": `
        import "./slow.mjs";
        const never = () => import("./a.mjs");
        import("./b.mjs").then(() => console.log("done"));
      `,
    });
  });

  it("completes such a cycle with the module that is asked for", async () => {
    await modulesPrintAsNode({
      "a.mjs": `import "./b.mjs"; console.log("a0"); await 0; console.log("a1");`,
      "b.mjs": `import "./a.mjs"; console.log("b0"); await 0; await 0; await 0; await 0; await 0; console.log("b1");`,
      "entry.mjs": `
        const never = () => import("./a.mjs");
        import("./b.mjs").then(() => console.log("done"));
      `,
    });
  });

  it("resumes the modules that wait in the order in which the program asked for them", async () => {
    await modulesPrintAsNode({
      "slow.mjs": `await 0; await 0; await 0; await 0; console.log("slow");`,
      "p.mjs": `import "./slow.mjs"; console.log("p");`,
      "q.mjs": `import "./slow.mjs"; console.log("q");`,
      "entry.mjs": `const later = () => import("./p.mjs"); import("./q.mjs"); later();`,
    });
  });

  it("rejects no sooner for a module that throws at once", async () => {
    await modulesPrintAsNode({
      "slow.mjs": `await 0;`,
      "ok.mjs": `console.log("runs");`,
      "bad.mjs": `throw new RangeError("no");`,
      "entry.mjs": `
        import "./slow.mjs";
        import("./ok.mjs").then(() => console.log("ok"));
        import("./bad.mjs").catch(() => console.log("bad"));
      `,
    });
  });

  it("rejects for a member of a cycle whose root has failed", async () => {
    await modulesPrintAsNode({
      "root.mjs": `import "./member.mjs"; await 0; throw new RangeError("root");`,
      "member.mjs": `import "./root.mjs"; await 0; console.log("member");`,
      "entry.mjs": `
        for (const name of ["./root.mjs", "./member.mjs"])
          await (name === "./root.mjs" ? import("./root.mjs") : import("./member.mjs")).catch((error) => console.log("" + error.message));
      `,
    });
  });

  it("starts nothing behind a request whose cycle has failed", async () => {
    await modulesPrintAsNode({
      "member.mjs": `import "./root.mjs"; export {};`,
      "root.mjs": `import "./member.mjs"; throw new RangeError("root");`,
      "after.mjs": `console.log("after runs"); await 0; export {};`,
      "both.mjs": `import "./member.mjs"; import "./after.mjs";`,
      "entry.mjs": `
        await import("./root.mjs").catch((error) => console.log("" + error.message));
        await import("./both.mjs").catch((error) => console.log("" + error.message));
      `,
    });
  });
});

describe("#9209 what is known of a graph before it runs", () => {
  /** The names of awaiting modules are capital letters, and a request behind a `-` is deferred. */
  const graphOf = (edges: Record<string, string>, ...roots: string[]) =>
    asyncModuleGraph(
      roots,
      (name) =>
        [...edges[name]!.matchAll(/(-?)(.)/g)].map(([, mark, module]) => ({ module: module!, deferred: !!mark })),
      (name) => name < "a",
    );

  it("waits for each request, and for all of another cycle", () => {
    const graph = graphOf({ e: "rm", r: "s", s: "r", m: "s" }, "e");
    const waits = (name: string) => graph.waitsOf(name).map(({ module, inCycle }) => module + (inCycle ? "?" : ""));
    expect(graph.modules.join("")).toBe("srme");
    expect([waits("r"), waits("s"), waits("m").sort()]).toEqual([["s?"], ["r?"], ["r", "s"]]);
    expect([...graph.cycleOf("s")].sort()).toEqual(["r", "s"]);
  });

  it("does not wait for itself", () => {
    expect(graphOf({ a: "a" }, "a").waitsOf("a")).toEqual([]);
  });

  it("waits for the nearest modules below a deferred one that await (#9542)", () => {
    const graph = graphOf({ a: "-b", b: "c-D", c: "E", D: "F", E: "", F: "" }, "a", "b");
    expect(graph.waitsOf("a").map(({ module }) => module)).toEqual(["E", "D"]);
    expect(graph.reachableFrom("b").join("")).toBe("bcEDF");
  });
});
