// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9541) A round of the object flow leaves out the walks that would find nothing new. Walking them all the same must
// give the same types, in the same order and after as many rounds.
import { readdirSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import { Audit } from "../src/ir/analysis/object-flow/audit.js";
import { Growth } from "../src/ir/analysis/object-flow/growth.js";
import type { Known } from "../src/ir/analysis/object-flow/known.js";
import { knownTypes } from "../src/ir/analysis/object-flow/known-types.js";
import { isBinding, isFunction } from "../src/ir/analysis/object-flow/source-index.js";
import { Fact, Steps } from "../src/ir/analysis/steps.js";
import { ts } from "../src/ts-api.js";
import { programsIn } from "./helpers/type-view-programs.ts";

afterEach(() => vi.restoreAllMocks());

const shown = ({ types, open }: Known): string => {
  const names = [...types].map((type) =>
    typeof type === "string"
      ? type
      : `${type.name}@${typeof type.origin.at === "string" ? type.origin.at : type.origin.at.pos}`,
  );
  return [...names, open ? `${open.reason}@${open.at.pos}/${open.from}` : ""].join("|");
};

interface Found {
  readonly facts: readonly string[];
  readonly walks: number;
}

/** All that the object flow says of a program, and how many walks that took. */
function found(text: string, isAudited: boolean, walksAll: boolean): Found {
  const { entryFile, checker } = analyzeMultiSource({ "./source.js": text }, "./source.js", undefined, {
    allowJs: true,
  });
  let walks = 0;
  const { walk } = Growth.prototype;
  const spy = vi.spyOn(Growth.prototype, "walk").mockImplementation(function (this: Growth, step, run) {
    const counted = (): void => {
      walks++;
      run();
    };
    if (walksAll) this.steps.run(step, counted);
    else walk.call(this, step, counted);
  });
  const audit = isAudited ? new Audit() : undefined;
  const known = knownTypes(entryFile, checker, { audit });
  spy.mockRestore();
  const facts = [`${known.flow.growth.round} rounds, ${known.flow.growth.count} found`];
  const visit = (node: ts.Node): void => {
    if (ts.isExpression(node)) facts.push(`${node.pos} ${shown(known.expression(node))}`);
    if (isBinding(node) || isFunction(node)) facts.push(`${node.pos} declared ${shown(known.declared(node))}`);
    ts.forEachChild(node, visit);
  };
  visit(entryFile);
  for (const finding of audit?.findings ?? [])
    facts.push(JSON.stringify(finding, (key, value: unknown) => (key === "at" ? (value as ts.Node).pos : value)));
  return { facts, walks };
}

const PROGRAMS: [name: string, source: string][] = [
  [
    "an inner function stores in a variable of the one around it, after that was read",
    `function outer() { let x = 1; function inner() { x = 's'; } const read = () => x; const a = read(); inner(); return a; }
     const r = outer(); r;`,
  ],
  [
    "a chain that moves one value a round",
    `var a, b, c, d; function step() { a = b; b = c; c = d; d = []; } step(); function user() { return a; } user();`,
  ],
  [
    "a property that is read before anything stores it",
    `const o = {}; function read() { return o.x; } read(); function late() { o.x = 1; o.y = 's'; } late(); read();`,
  ],
  [
    "an object that gets a getter, a new prototype and a frozen state late",
    `const o = { n: 1 }; function read() { return o.n + o.m; } read();
     function change() { Object.defineProperty(o, "m", { get() { return 's'; } }); Object.setPrototypeOf(o, { k: 1 });
       Object.freeze(o); delete o.n; } change(); read();`,
  ],
  [
    "a function that turns out to run earlier than it seemed",
    `function user() { return v; } function wrap(f) { return f(); } export function later() { return user(); }
     wrap(user); var v = 1; wrap(user);`,
  ],
  [
    "names that code can reach without spelling them",
    `var seen; function f(o) { with (o) { seen = value; } } f({ value: 1 }); f({ value: 's', seen: 0 }); seen;`,
  ],
  [
    "a built-in that calls itself through a callback",
    `const run = [1, 2].map; function go(f, x) { return f.call([x], (y) => go(f, y)); } go(run, 1);`,
  ],
];

describe("#9541 a round walks only what can find something new", () => {
  const files = readdirSync(new URL("./fixtures/type-view/programs/", import.meta.url)).map((file) =>
    file.replace(/\.js$/, ""),
  );
  const all = [...PROGRAMS, ...files.flatMap(programsIn)];

  it.each([false, true])("gives what walking everything gives, with an audit: %s", (isAudited) => {
    let [walks, allWalks] = [0, 0];
    for (const [name, source] of all) {
      const some = found(source, isAudited, false);
      const every = found(source, isAudited, true);
      expect(some.facts, name).toEqual(every.facts);
      walks += some.walks;
      allWalks += every.walks;
    }
    expect(walks).toBeLessThan(allWalks / 2);
  });

  it("sees what an inner function stores", () => {
    const { facts } = found(PROGRAMS[0]![1], false, false);
    expect(facts.at(-1)).toMatch(/ int32\|string\|$/);
  });
});

describe("#9541 steps", () => {
  it("are due again when what they read changes, also while they run", () => {
    const due: string[] = [];
    const steps = new Steps<string>((step) => due.push(step));
    const [one, two] = [new Fact<string>(), new Fact<string>()];
    steps.run("a", () => steps.read(one));
    steps.run("b", () => {
      steps.read(one);
      steps.read(two);
      steps.run("inner", () => steps.read(two));
      steps.changed(two);
    });
    expect(due.splice(0)).toEqual(["b", "inner"]);
    steps.changed(one);
    expect(due.splice(0)).toEqual(["a", "b"]);
    // Nobody has read it since.
    steps.changed(one);
    expect(due).toEqual([]);
  });
});
