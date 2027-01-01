// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) Runs a program whose sealed constructors have structs, and compares its answer with the JS engine's. Without
 * structs the same program is what it was before, which the tests of those features cover.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createContext, runInContext } from "node:vm";
import { expect, vi } from "vitest";
import type { BuildPreference } from "../../src/shared/contracts/build-preference.js";
import { holdsInstances } from "../../src/ir/analysis/object-flow/array-forms.js";
import { constructionOf } from "../../src/ir/classes/constructed-instances.js";
import * as facts from "../../src/ir/classes/sealed-facts.js";
import { compile, compileMulti } from "../../src/test262/test262-prepared-entry.js";
import { ts } from "../../src/ts-api.js";

/** `no-calls`: no call is known to run one function. `wrong`: the claim that nothing but instances of sealed constructors reaches any access of one. */
type Claims = "real" | "none" | "no-calls" | "wrong";

const structs = {
  claims: "real" as Claims,
  names: [] as string[],
  /** (#9433) The texts of the object literals that make structs. */
  literals: [] as string[],
  calls: [] as string[],
  named: [] as string[],
  makers: [] as string[],
  /** (#9702) The accesses that run a getter or setter with a direct call, by their texts. */
  accessors: [] as string[],
  /** (#9508) What is known at each `instanceof`, by its text; functions with several bodies can know several things. */
  tests: {} as Record<string, string>,
  hasArrays: false,
  holdsInstances: false,
  /** (#10795) The functions whose function object never runs, by what they are assigned to or their names. */
  idle: [] as string[],
  /** (#10808) The names of functions that run once that have a global each. */
  shared: [] as string[],
};
const { sealedFacts } = facts;
type SealedAccess = ReturnType<facts.SealedView["accesses"]["get"]> & {};
/** (#10719) An access under a key that is not spelled has one of these for each name. */
const accessesIn = ({ accesses, choices }: Pick<facts.SealedView, "accesses" | "choices">) => [
  ...accesses,
  ...[...choices].flatMap(([node, each]) => [...each.values()].map((access) => [node, access] as const)),
];
vi.spyOn(facts, "sealedFacts").mockImplementation((known, isVector, replacesBody) => {
  const real = sealedFacts(known, isVector, replacesBody);
  if (structs.claims === "none") return { ...real, constructors: [], areWorthStructs: false };
  // A program that would get few structs gets none (`sealed-program.ts`).
  const makers = real.areWorthStructs ? real.constructors : [];
  const [literals, functions] = [true, false].map((ofLiterals) =>
    makers.filter(({ isLiteral }) => isLiteral === ofLiterals),
  );
  structs.names = functions!.map(({ layout }) => layout.name).sort();
  structs.literals = literals!.map(({ layout }) => layout.declaration.getText()).sort();
  structs.hasArrays = real.arrays.exist;
  structs.shared = real.oneRun.map(({ name }) => name).sort();
  if (structs.claims === "no-calls") {
    const [ofClasses, ofFunctions] = [true, false].map((isClass) =>
      [...real.constructions].filter(([, { maker }]) => ts.isClassLike(maker.layout.declaration) === isClass),
    );
    const constructions = new Map([
      ...ofClasses!,
      ...ofFunctions!.map(([node, each]) => [node, { ...each, callable: undefined, isSteady: false }] as const),
    ]);
    // `+` on a struct, `new` of a class and accessors have no other way than their direct calls.
    const running = accessesIn(real).flatMap(([, { getters, setters }]) => [...getters.values(), ...setters.values()]);
    const needed = new Set([
      ...running,
      ...[...real.addends.values()].flat().map(({ callable }) => callable),
      ...ofClasses!.map(([, { callable }]) => callable!),
    ]);
    const bodies = new Map([...real.bodies].filter(([callable]) => needed.has(callable)));
    const others = { calls: new Map(), generalConstructions: new Map(), hasIdleObject: () => false };
    return { ...real, ...others, constructions, bodies };
  }
  const views = [real, ...real.bodies.values()];
  structs.holdsInstances = views
    .flatMap(({ arrays: { accesses, calls } }) => [...accesses.values(), ...calls.values()])
    .some(({ elements }) => holdsInstances(elements));
  const calls = views.flatMap((view) => [...view.calls.keys()]);
  const [named, others] = [true, false].map((ofNames) =>
    calls.flatMap(({ expression }) => (ts.isIdentifier(expression) === ofNames ? [expression.getText()] : [])),
  );
  structs.calls = [...new Set(others)].sort();
  structs.named = [...new Set(named)].sort();
  const running = views.flatMap((view) =>
    accessesIn(view).filter(([, { getters, setters }]) => getters.size + setters.size > 0),
  );
  structs.accessors = [...new Set(running.map(([node]) => node.getText()))].sort();
  const tests = new Map<string, Set<string>>();
  for (const { instanceTests } of views)
    for (const [node, { passing, others }] of instanceTests) {
      const known = [...passing.map(({ layout }) => layout.name).sort(), others].join();
      tests.set(node.getText(), (tests.get(node.getText()) ?? new Set()).add(known));
    }
  structs.tests = Object.fromEntries([...tests].map(([text, known]) => [text, [...known].sort().join(" or ")]));
  structs.makers = [...real.constructions]
    .filter(([, { callable }]) => callable)
    .map(([node]) => constructionOf(node as ts.Expression).getText());
  const idle = [...real.bodies.keys()].flatMap(({ fn, isApart }) =>
    !isApart && real.hasIdleObject(fn) ? [nameOf(fn)] : [],
  );
  structs.idle = [...new Set(idle)].sort();
  if (structs.claims === "real") return real;
  const wrong = (access: SealedAccess): SealedAccess => ({ ...access, hasOtherReceivers: false });
  const accesses = new Map([...real.accesses].map(([node, access]) => [node, wrong(access)]));
  const choices = new Map(
    [...real.choices].map(([node, each]) => [node, new Map([...each].map(([name, access]) => [name, wrong(access)]))]),
  );
  return { ...real, accesses, choices };
});

const nameOf = ({ name, parent }: ts.FunctionLikeDeclaration | ts.ClassLikeDeclaration): string =>
  (ts.isBinaryExpression(parent) ? parent.left : (name ?? parent)).getText();

const OPTIONS = {
  fileName: "sealed.ts",
  allowJs: true,
  skipSemanticDiagnostics: true,
  target: "standalone",
  // The reader's `export` makes it a module, whose code would be strict, unlike the engine's script.
  inferModuleStrictArguments: false,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
} as const;

/** (#9664) What `compiling` gives, and the constructors that the compiler made structs for in it. */
export async function structsIn<T>(compiling: () => Promise<T>): Promise<{ result: T; names: readonly string[] }> {
  structs.claims = "real";
  structs.names = [];
  return { result: await compiling(), names: structs.names };
}

/** The program's `test()` gives a string; the module answers it one unit at a time. */
const READER = `
var __text;
export function unit(i: number): number { if (i === 0) __text = String(test()); return i < __text.length ? __text.charCodeAt(i) : -1; }`;

type Compiled = Awaited<ReturnType<typeof compile>>;

async function compiledWith(claims: Claims, compiling: () => Promise<Compiled>): Promise<Compiled> {
  structs.claims = claims;
  structs.names = [];
  structs.literals = [];
  structs.calls = [];
  structs.named = [];
  structs.accessors = [];
  structs.tests = {};
  structs.hasArrays = false;
  structs.holdsInstances = false;
  structs.idle = [];
  structs.shared = [];
  const result = await compiling();
  expect(result.success, result.success ? "" : JSON.stringify(result.errors)).toBe(true);
  return result;
}

export const compiled = (source: string, claims: Claims, options: object = {}): Promise<Compiled> =>
  compiledWith(claims, () => compile(source + READER, { ...OPTIONS, ...options } as never));

export const binaryOf = async (source: string, claims: Claims, options?: object): Promise<Uint8Array> =>
  (await compiled(source, claims, options)).binary;

/** (#9609) Where direct calls run the function, the body that they run. */
function functionIn(wat: string, name: string): string {
  const body = wat.indexOf(`(func $${name}__body_0 `);
  const start = body < 0 ? wat.indexOf(`(func $${name} `) : body;
  return wat.slice(start, wat.indexOf("\n  (func", start + 1));
}

/** The text of the program's function `name`. */
export const textOf = async (source: string, name: string): Promise<string> =>
  functionIn((await compiled(source, "real", { emitWat: true })).wat, name);

/** (#9698) What the compiled `test()` gives, and the text of `name` with the names of the functions that it calls. */
export async function answerAndCallsOf(source: string, name: string): Promise<{ answer: string; text: string }> {
  const { binary, wat } = await compiled(source, "real", { emitWat: true });
  const functions = [...wat.matchAll(/\n {2}\((?:import "[^"]*" "[^"]*" \()?func \$([^\s)]+)/g)].map(
    ([, each]) => each,
  );
  const text = functionIn(wat, name).replace(/\bcall (\d+)/g, (_, index) => `call $${functions[index]}`);
  return { answer: await answerIn(binary), text };
}

/** What the compiled `test()` gives, and the text of the program's function `name`. */
export async function answerAndTextOf(source: string, name: string): Promise<{ answer: string; text: string }> {
  const { binary, wat } = await compiled(source, "real", { emitWat: true });
  return { answer: await answerIn(binary), text: functionIn(wat, name) };
}

const answerOf = async (source: string, claims: Claims, options?: object): Promise<string> =>
  answerIn(await binaryOf(source, claims, options));

/** What the compiled `test()` gives. */
export async function answerIn(binary: Uint8Array): Promise<string> {
  const { exports } = (await WebAssembly.instantiate(binary as BufferSource, {})).instance;
  const unit = exports.unit as (i: number) => number;
  let answer = "";
  for (let i = 0, code = unit(0); code >= 0; code = unit(++i)) answer += String.fromCharCode(code);
  return answer;
}

/** (#10795) The functions of the last program whose function object never runs. */
export const idleObjects = (): readonly string[] => structs.idle;
/** (#10808) The names of the last program's functions that run once that have a global each. */
export const namesInGlobals = (): readonly string[] => structs.shared;
/** (#9383) Whether the compiler made Wasm arrays for some arrays of the last program. */
export const hadArrays = (): boolean => structs.hasArrays;
/** (#10837) Whether some of them hold references to structs. */
export const hadInstanceArrays = (): boolean => structs.holdsInstances;
/** (#9395) The callees of the last program's direct calls that are no names, in order and each once. */
export const directCalls = (): readonly string[] => structs.calls;
/** (#9609) The functions that the last program calls directly by their names. */
export const namedCalls = (): readonly string[] => structs.named;

/** What the compiled `test()` gives, and the constructors that the compiler made structs for. */
export async function run(
  source: string,
  claims: Claims = "real",
  options?: object,
): Promise<{ answer: string; sealed: string[] }> {
  return { answer: await answerOf(source, claims, options), sealed: structs.names };
}

export const engineAnswerOf = (source: string): string => String(runInContext(`${source}\ntest()`, createContext({})));

/** The program answers as in the JS engine, with the instances of `sealed` as structs. */
export async function check(source: string, sealed: readonly string[]): Promise<void> {
  expect(await run(source)).toEqual({ answer: engineAnswerOf(source), sealed });
}

/** (#10133) The same for a program without `export`, in which functions are sloppy: it throws a wrong answer itself. */
export async function checkScript(source: string, sealed: readonly string[]): Promise<void> {
  const answer = JSON.stringify(engineAnswerOf(source));
  const script = `${source}\nvar answer = test();\nif (answer !== ${answer}) throw new Error(answer);`;
  const { binary } = await compiledWith("real", () => compile(script, { ...OPTIONS, fileName: "sealed.js" } as never));
  const { exports } = (await WebAssembly.instantiate(binary as BufferSource, {})).instance;
  (exports.__module_init as (() => void) | undefined)?.();
  expect(structs.names).toEqual(sealed);
}

/** (#9702) The program answers as in the JS engine, and exactly these `accesses` run accessors with direct calls. */
export async function checkAccessors(source: string, accesses: readonly string[]): Promise<void> {
  expect(await answerOf(source, "real")).toBe(engineAnswerOf(source));
  expect(structs.accessors).toEqual([...accesses].sort());
}

/** The program answers as in the JS engine, with the objects of exactly these `literals` as structs. */
export async function checkLiterals(source: string, literals: readonly string[]): Promise<void> {
  expect(await answerOf(source, "real")).toBe(engineAnswerOf(source));
  expect(structs.literals).toEqual([...literals].sort());
}

/** (#9611) The literals whose objects are structs in a build with this preference. */
export async function structLiterals(source: string, prefer?: BuildPreference): Promise<readonly string[]> {
  await compiledWith("real", () => compile(source + READER, { ...OPTIONS, prefer } as never));
  return structs.literals;
}

/**
 * (#9165) The same for modules by file name, of which `main.mjs` exports `test`. A typed entry stands before them, so
 * each of them is a module that others import.
 */
export async function checkModules(
  modules: Readonly<Record<string, string>>,
  sealed: readonly string[],
  target: "standalone" | "linear" = "standalone",
): Promise<void> {
  const files = { ...modules, "entry.ts": `import { test } from "./main.mjs";${READER}` };
  const { fileName: _, inferModuleStrictArguments: _script, ...options } = OPTIONS;
  const { binary } = await compiledWith("real", () => compileMulti(files, "entry.ts", { ...options, target } as never));
  expect({ answer: await answerIn(binary), sealed: structs.names }).toEqual({
    answer: await engineAnswerOfModules(modules),
    sealed,
  });
}

async function engineAnswerOfModules(modules: Readonly<Record<string, string>>): Promise<string> {
  const directory = mkdtempSync(join(tmpdir(), "js2-modules-"));
  try {
    for (const [name, text] of Object.entries(modules)) writeFileSync(join(directory, name), text);
    const { test } = await import(/* @vite-ignore */ pathToFileURL(join(directory, "main.mjs")).href);
    return String(test());
  } finally {
    rmSync(directory, { recursive: true });
  }
}

/** The program answers as in the JS engine, with exactly the calls of `calls` direct and with none. */
export async function checkCalls(source: string, calls: readonly string[]): Promise<void> {
  const expected = engineAnswerOf(source);
  expect(await answerOf(source, "real")).toBe(expected);
  expect(structs.calls).toEqual([...calls].sort());
  expect(await answerOf(source, "no-calls")).toBe(expected);
}

/** The program answers as in the JS engine, and `tests` is what is known at its `instanceof`s, by their texts. */
export async function checkInstanceTests(source: string, tests: Readonly<Record<string, string>>): Promise<void> {
  expect(await answerOf(source, "real")).toBe(engineAnswerOf(source));
  expect(structs.tests).toEqual(tests);
}

/** Each `new` of the program that runs its constructor with a direct call. */
export async function directConstructions(source: string): Promise<readonly string[]> {
  await binaryOf(source, "real");
  return structs.makers;
}

export const POINT = `
function P(x, y) { this.x = x; this.y = y; }
P.prototype.add = function (o) { return new P(this.x + o.x, this.y + o.y); };
P.prototype.who = function () { return "P"; };
`;
export const REPORT = `
var out = [];
function t(f) { try { out.push(String(f())); } catch (e) { out.push(e instanceof TypeError ? "TypeError" : "other"); } }
function id(v) { return v; }
`;

/** The program answers as in the JS engine, whatever structs it has. */
export const agrees = async (source: string): Promise<void> => {
  for (const target of ["standalone", "linear"])
    expect((await run(source, "real", { target })).answer).toBe(engineAnswerOf(source));
};

/** Runs the code, and gives what it passes to `see`. */
export const programOf = (code: string): string =>
  `var out = []; function see(v) { out.push(String(v)); } ${code} function test() { return out.join(); }`;
