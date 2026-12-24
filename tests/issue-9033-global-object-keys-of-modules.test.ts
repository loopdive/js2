// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9033) Properties a program creates through `globalThis`, in programs of several modules and read by their bare
// name, on the strict Prepared entry; Node answers.
import { describe, it } from "vitest";
import { modulesAgreeWithNode, type ModuleFiles } from "./helpers/prepared-module-agreement.js";
import { agreesWithNode, runnerOptions, scriptRealmOut } from "./helpers/prepared-node-agreement.js";

/** An entry that notes what each `t(() => …)` in `body` answers or throws. */
const entry = (body: string, imports = `import "./other.mjs";`): string => `${imports}
let out = "";
const t = (f) => { try { out += String(f()) + ";"; } catch (error) { out += error.name + ";"; } };
${body}`;

const agree = (programs: Readonly<Record<string, ModuleFiles>>): void => {
  for (const [name, files] of Object.entries(programs)) it(name, () => modulesAgreeWithNode(files));
};

describe("#9033 the global object of a program of several modules", () => {
  agree({
    "a key another module creates through an alias": {
      "entry.mjs": entry(`t(() => globalThis.v); t(() => typeof globalThis.w); t(() => "v" in globalThis);`),
      "other.mjs": `const g = globalThis; g.v = 5;`,
    },
    "a key a function of another module creates": {
      "entry.mjs": entry(`t(f); t(f); t(() => globalThis.n);`, `import { f } from "./other.mjs";`),
      "other.mjs": `const g = globalThis; export const f = () => { g.n = (g.n ?? 0) + 1; return g.n; };`,
    },
    "the global object as an argument": {
      "entry.mjs": entry(`f(globalThis); t(() => globalThis.pp.length);`, `import { f } from "./other.mjs";`),
      "other.mjs": `export function f(g) { g.pp = [1, 2]; }`,
    },
    "a descriptor, `delete` and an own-key test": {
      "entry.mjs": entry(`
t(() => JSON.stringify(Object.getOwnPropertyDescriptor(globalThis, "v")));
t(() => Object.getOwnPropertyDescriptor(globalThis, "w"));
delete globalThis.v;
t(() => Object.hasOwn(globalThis, "v"));`),
      "other.mjs": `Object.defineProperty(globalThis, "v", { value: 5, configurable: true });`,
    },
    "a module's own names, which are no properties": {
      "entry.mjs": entry(`var own = 1; const g = globalThis; t(() => "own" in g); t(() => g.m); t(() => g.k);`),
      "other.mjs": `export var k = 1; var m = 2;`,
    },
    "a plain `.js` file imported for its effect": {
      "entry.mjs": entry(`t(() => globalThis.w); t(() => "x" in globalThis);`, `import "./other.js";`),
      "other.js": `(function (g) { g.w = 3; })(globalThis); var x = 1;`,
    },
    "a namespace object kept there, with `import()` beside it": {
      "entry.mjs": entry(
        `globalThis.held = ns; const loaded = await import("./other.mjs"); t(() => held.k + loaded.k + globalThis.v);`,
        `import * as ns from "./other.mjs";`,
      ),
      "other.mjs": `export const k = 1; const g = globalThis; g.v = 2;`,
    },
    "a store to a name nothing binds, which throws in every module": {
      "entry.mjs": entry(
        `t(() => { nope = 1; }); t(() => failed); t(() => "nope" in globalThis);`,
        `import { failed } from "./other.mjs";`,
      ),
      "other.mjs": `export let failed; try { nope = 1; } catch (error) { failed = error.name; }`,
    },
  });
});

describe("#9033 a name nothing binds reads the property `globalThis` holds", () => {
  agree({
    "before it exists, while it does and after its deletion": {
      "entry.mjs": entry(`
t(() => v); t(() => typeof v);
globalThis.v = 1;
t(() => v);
delete globalThis.v;
t(() => v); t(() => typeof v);`),
      "other.mjs": `export {};`,
    },
    "written by its bare name": {
      "entry.mjs": entry(
        `globalThis.v = 1; v = 2; v++; v += 3; t(read); delete globalThis.v; t(() => { v = 1; }); t(() => typeof v);`,
        `import { read } from "./other.mjs";`,
      ),
      "other.mjs": `export const read = () => v;`,
    },
    "called and constructed": {
      "entry.mjs": entry(`t(() => f()); t(() => new C().x); t(() => f.name);`),
      "other.mjs": `
globalThis.f = function () { "use strict"; return this === undefined; };
globalThis.C = class { x = 4; };`,
    },
    "behind bindings of the same name": {
      "entry.mjs": entry(
        `
globalThis.v = 1;
t(() => { const v = 2; return v; }); t(() => ((v) => v)(3)); t(() => v + exported); t(read);
t(() => late); let late = 1;`,
        `import { v as exported, read } from "./other.mjs";`,
      ),
      "other.mjs": `export let v = 5; export const read = () => v; globalThis.late = 7;`,
    },
    "in classes, literals and templates": {
      "entry.mjs": entry(`
class A { v = v; static s = v; m() { return v; } }
t(() => new A().v + A.s + new A().m()); t(() => ({ v }).v); t(() => \`\${v}\`);`),
      "other.mjs": `globalThis.v = 3;`,
    },
    "created by `??=`, a pattern, `Object.assign` and an accessor": {
      "entry.mjs": entry(`
globalThis.a ??= 4; [globalThis.b] = [6]; Object.assign(globalThis, { c: 7 });
Object.defineProperty(globalThis, "d", { get() { return 8; } });
t(() => a + b + c); t(() => d); t(() => { d = 1; });`),
      "other.mjs": `export {};`,
    },
    "spelled as an element, and of a name only a host has": {
      "entry.mjs": entry(`
t(() => typeof window);
globalThis["v"] = 4; globalThis.window = globalThis; globalThis.name = "n"; globalThis.ns = globalThis.ns || {}; ns.k = 1;
window.x = 2;
t(() => v); t(() => window.x + globalThis.x); t(() => name); t(() => ns.k); t(() => window === globalThis);`),
      "other.mjs": `export {};`,
    },
    "in a program of one module": { "entry.mjs": entry(`globalThis.v = 5; t(() => v);`, "") },
  });

  for (const [name, source] of Object.entries({
    "of a Script": `globalThis.v = 5; function read() { return v; } var out = typeof v + read();`,
    "of a Script, in a \`with\` body": `globalThis.v = 5; var out; with ({ w: 1 }) { out = v + "," + w; }`,
    "of a Script that declares it": `var v = 1; let w = 2; globalThis.v = 5; globalThis.w = 6; var out = v + "," + w;`,
  }))
    it(name, () => agreesWithNode(source, true, runnerOptions(), scriptRealmOut));
});
