// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The list of tests of one program, as a module that every test framework here registers with. It is the shared shim
// of the upstream suites (`upstream-suite-runner.mjs`) plus the names of the files and groups a test belongs to.
import { UPSTREAM_TEST_STANDALONE_EXPORTS } from "../upstream-standalone-lane.mjs";
import { UPSTREAM_TEST_EXPORTS, UPSTREAM_TEST_SHIM_NODE } from "../upstream-suite-runner.mjs";

/** Stands between the file and the name of a test in the name that the program reports. */
export const FILE_END = "\t";

/** The test that a file has in place of its own where it cannot be loaded. */
export const NOT_LOADED = "the file could not be loaded";

const NAMED_REGISTRATION = `
const currentGroups: string[] = [];
let currentFile = "";
let endsOfFile: any[] = [];
const allHooks: any[] = [__upstreamBeforeEach, __upstreamAfterEach, __upstreamBeforeAll, __upstreamAfterAll];
let hooksOfSetup: any[] = [[], [], [], []];
/** The hooks that the package's setup module registered belong to every file. */
export function endSetup(): void {
  hooksOfSetup = allHooks.map((hooks) => hooks.slice());
}
let atEnd: any[] = [];
/** Vitest and Jest collect a file's suites and tests first, and read them when the file has run. */
export function atEndOfFile(work: any): void {
  atEnd.push(work);
}
const start = process.cwd();
let folder = { path: start };
function enter(path: string): void {
  if (process.cwd() !== path) process.chdir(path);
}
/**
 * What follows belongs to this file, and the hooks of the one before do not. Each file begins in the same working
 * directory, and its tests run in the one that it leaves.
 */
export function beginFile(name: string): void {
  currentFile = name;
  folder.path = process.cwd();
  enter(start);
  const own = { path: start };
  folder = own;
  allHooks.forEach((hooks, index) => hooks.splice(0, hooks.length, ...hooksOfSetup[index]));
  beforeAll(() => enter(own.path));
  const ends: any[] = (endsOfFile = []);
  afterAll(async () => {
    while (ends.length > 0) await ends.pop()();
  });
}
/** Runs the hook after the last test of the file, also where no test follows it. */
export const afterFile = (hook: any): void => void endsOfFile.push(hook);
/** What returns.js saw, by the name of the function. */
export const returned = new Map<string, any>();
export const fileName = (): string => currentFile;
/** Runs a file, which registers its tests. What it throws costs only its own, as in a runner with a process for each. */
export async function loadFile(name: string, load: any): Promise<any> {
  beginFile(name);
  atEnd = [];
  try {
    const exported = await load();
    for (const work of atEnd) work();
    return exported;
  } catch (error) {
    register(${JSON.stringify(NOT_LOADED)}, () => {
      throw error;
    });
  }
}
/** Answers the name that the test has within its file. */
export function register(name: string, body: any): string {
  const fullName = currentGroups.concat(String(name)).join(" > ");
  __upstreamRegister(currentFile + ${JSON.stringify(FILE_END)} + fullName, body);
  return fullName;
}
/** Runs the body of a suite, whose tests and hooks belong to it. */
export function group(name: any, body: any): void {
  currentGroups.push(typeof name === "function" ? name.name : String(name));
  try {
    describe("", body);
  } finally {
    currentGroups.pop();
  }
}
/** A framework's own comparison of a value with an inline snapshot: answers what is wrong, if anything. */
export function compareInlineSnapshotsWith(compare: any): void {
  __upstreamInlineMismatch = compare;
}
/** One test or suite for each row, as Jest and Vitest make them. */
export function tableTests(add: any, cases: any, ...values: any[]): any {
  const rows = cases.raw ? __upstreamTableRows(cases, values) : cases;
  return (name: string, ...rest: any[]) => {
    const body = rest.find((value) => typeof value === "function");
    for (const row of rows) {
      const args = Array.isArray(row) ? row : [row];
      let next = 0;
      const title = String(name).replace(/%[sdifjo]/g, () => String(args[next++]));
      add(title, () => body(...args));
    }
  };
}
export const text = __upstreamValue;
export const matcher = __upstreamMatcher;
export const same = (actual: any, expected: any): boolean => __upstreamSame(actual, expected);
export { afterAll, afterEach, beforeAll, beforeEach, expect, expectTypeOf, vi };
`;

export const REGISTRY_SOURCE = [
  UPSTREAM_TEST_SHIM_NODE,
  UPSTREAM_TEST_EXPORTS,
  NAMED_REGISTRATION,
  UPSTREAM_TEST_STANDALONE_EXPORTS,
].join("\n");

/** What the entry of a program hands on, for Node (`runNative`) and for the compiled module. */
export const REGISTRY_EXPORTS = [
  ...[...UPSTREAM_TEST_EXPORTS.matchAll(/export (?:async )?function (\w+)/g)].map((match) => match[1]),
  ...[...UPSTREAM_TEST_STANDALONE_EXPORTS.matchAll(/export function (\w+)/g)].map((match) => match[1]),
];

/** Where Node finds the registry: its loaders for the two kinds of modules would each make one of their own. */
export const REGISTRY_IN_NODE = Symbol.for("js2.own-tests");
const NAMES = REGISTRY_SOURCE.matchAll(/^export (?:async )?(?:function|const) (\w+)|^export \{(.*)\};$/gm);
const EXPORTS = [...NAMES].flatMap(([, name, list]) => (name ? [name] : list.split(",").map((part) => part.trim())));
export const REGISTRY_IN_NODE_SOURCE = `
const registry = (globalThis as any)[Symbol.for("${REGISTRY_IN_NODE.description}")];
export const { ${EXPORTS.join(", ")} } = registry;
`;
