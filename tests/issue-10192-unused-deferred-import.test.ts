// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #10192 — A module whose `import defer` no code uses still requests the module. Node 25 has no `import defer`, so the
// expected lines are written out.
import { it } from "vitest";
import { modulesPrint } from "./helpers/prepared-module-agreement.js";

it("#10192 a deferred module is not ready while one that it defers is being evaluated", async () => {
  await modulesPrint(
    {
      "awaits.mjs": `import "./uses.mjs"; await 0; console.log("awaited");`,
      "deferred.mjs": `import defer * as unused from "./awaits.mjs"; export const x = 1;`,
      "uses.mjs": `
        import defer * as ns from "./deferred.mjs";
        try { ns.x; console.log("too early"); } catch (error) { console.log(error.name); }
        globalThis.later = () => console.log(String(ns.x));`,
      "entry.mjs": `import "./awaits.mjs"; later();`,
    },
    ["TypeError", "awaited", "1"],
  );
});
