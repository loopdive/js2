// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9653: `using` and `await using` at the top level of a module, whose end disposes the resources.
import { it } from "vitest";
import { modulesPrint, modulesPrintAsNode } from "./helpers/prepared-module-agreement.js";

const SLOW = 300_000;

const RESOURCE = `const res = (name) => ({ name, [Symbol.dispose]() { console.log("end " + name); } });\n`;

it.each([
  [
    "disposes a module's resources in reverse at its end, before the module that imports it runs",
    {
      "entry.mjs": `import { early, read } from "./dep.mjs";
console.log("entry", early, read());`,
      "dep.mjs": `${RESOURCE}const name = () => a.name;
export let early;
try { name(); } catch (e) { early = e.name; }
console.log("start");
using a = res("a");
{ using a = res("inner"); }
using none = null, b = res("b");
console.log(name(), none);
try { a = 1; } catch (e) { console.log(e.name); }
export const read = () => name() + b.name;`,
    },
  ],
  [
    "disposes them with the error the module ends with",
    {
      "entry.mjs": `import("./dep.mjs").catch((e) => console.log(e.name, e.error, e.suppressed));`,
      "dep.mjs": `${RESOURCE}using a = res("a");
using b = { [Symbol.dispose]() { throw 1; } };
throw 2;`,
    },
  ],
  [
    "awaits in a module that declares resources",
    {
      "entry.mjs": `import { value } from "./dep.mjs";
console.log("entry", value);`,
      "dep.mjs": `${RESOURCE}using a = res("a");
await using b = { async [Symbol.asyncDispose]() { await null; console.log("end b"); } };
await using c = res("c");
export const value = await Promise.resolve(3);
console.log("body", value);`,
    },
  ],
  [
    "disposes after many statements and before the jobs, in modules that import each other",
    {
      "entry.mjs": `import { a } from "./dep.mjs";
export const probe = () => { try { return a.name; } catch (e) { return e.name; } };
console.log("entry");`,
      "dep.mjs": `${RESOURCE}import { probe } from "./entry.mjs";
let count = 0;
${"count++;\n".repeat(400)}export const a = { name: "a" };
Promise.resolve().then(() => console.log("job", count));
using b = res("b");
console.log("body", count);`,
    },
  ],
])("%s", (_, files) => modulesPrintAsNode(files), SLOW);

// Node 25 does not dispose a resource that the module exports.
it(
  "disposes a resource the module exports",
  () =>
    modulesPrint(
      {
        "entry.mjs": `import { a } from "./dep.mjs";
console.log("entry " + a.name);`,
        "dep.mjs": `${RESOURCE}using a = res("a");
export { a };`,
      },
      ["end a", "entry a"],
    ),
  SLOW,
);
