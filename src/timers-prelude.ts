// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8917) Timers of the ordinary pipeline's WASI commands, as a source prelude. The event loop calls a closure that it
 * finds in the source, without arguments. A callback that is any other value (`setTimeout(resolve, ms)`), or that has
 * arguments, is therefore called by a closure of the prelude.
 */
import type { CompilerSourceOriginSpan } from "./position-map.js";
import {
  type PreludeResult,
  type Replacement,
  declaresOneOf,
  isDeclaration,
  parseSource,
  withPrelude,
  withoutPrelude,
} from "./source-prelude.js";
import { ts } from "./ts-api.js";

const helperOf = (name: string): string => `__js2wasm_${name}`;

const helper = (name: string): string => `
const ${helperOf(name)} = (callback, delay, values) => {
  if (typeof callback !== "function") throw new TypeError('The "callback" argument must be of type function.');
  return ${name}(() => { callback(...values); }, delay);
};`;

/** Where each one's values for the callback start. */
const FIRST_VALUE: ReadonlyMap<string, number> = new Map([
  ["setTimeout", 2],
  ["setInterval", 2],
  ["queueMicrotask", 1],
]);

export function applyTimersPrelude(source: string, fileName: string): PreludeResult {
  const names = [...FIRST_VALUE.keys()].filter((name) => source.includes(name));
  if (names.length === 0) return withoutPrelude(source);
  const sf = parseSource(source, fileName);
  const calls = declaresOneOf(sf, new Set(names)) ? [] : callsWithOtherCallbacks(sf);
  if (calls.length === 0) return withoutPrelude(source);
  const prelude = `${[...new Set(calls.map(({ callee }) => callee.text))].map(helper).join("")}\n`;
  const origins: CompilerSourceOriginSpan[] = [
    {
      start: 1,
      end: prelude.length - 1,
      origin: { producer: "timers-prelude", role: "timer-callback" },
    },
  ];
  return withPrelude(source, sf, prelude, origins, calls.flatMap(throughHelper));
}

interface TimerCall {
  readonly callee: ts.Identifier;
  readonly args: ts.NodeArray<ts.Expression>;
  readonly firstValue: number;
}

function callsWithOtherCallbacks(sf: ts.SourceFile): TimerCall[] {
  const calls: TimerCall[] = [];
  const closures = closureNames(sf);
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression)) return;
    const { expression: callee, arguments: args } = node;
    const firstValue = FIRST_VALUE.get(callee.text);
    if (firstValue === undefined || args.length === 0) return;
    if (args.slice(0, firstValue).some(ts.isSpreadElement)) return;
    const [callback] = args;
    const isKnown = isClosure(callback) || (ts.isIdentifier(callback!) && closures.has(callback.text));
    const hasValues = args.length > firstValue && callee.text !== "queueMicrotask";
    if (!isKnown || hasValues) calls.push({ callee, args, firstValue });
  };
  visit(sf);
  return calls;
}

/** `f(callback, delay, a, b)` as `helper(callback, delay, [a, b])`. */
function throughHelper({ callee, args, firstValue }: TimerCall): Replacement[] {
  const toHelper = {
    start: callee.getStart(),
    end: callee.end,
    text: helperOf(callee.text),
  };
  const value = args[firstValue];
  if (value === undefined) {
    const missing = "undefined, ".repeat(2 - args.length);
    return [toHelper, { start: args.end, end: args.end, text: `, ${missing}[]` }];
  }
  return [toHelper, { start: value.pos, end: value.pos, text: "[" }, { start: args.end, end: args.end, text: "]" }];
}

const isClosure = (node: ts.Node | undefined): boolean =>
  node !== undefined && (ts.isArrowFunction(node) || ts.isFunctionExpression(node));

/** The names that stand for one function of the source wherever they are used. */
function closureNames(sf: ts.SourceFile): Set<string> {
  const closures = new Set<string>();
  const others = new Set<string>();
  const visit = (node: ts.Node): void => {
    ts.forEachChild(node, visit);
    if (!isDeclaration(node)) return;
    const { name } = node;
    if (name === undefined || !ts.isIdentifier(name)) return;
    const isFunction =
      ts.isFunctionDeclaration(node) ||
      (ts.isVariableDeclaration(node) && isConst(node) && isClosure(node.initializer));
    (isFunction && !closures.has(name.text) ? closures : others).add(name.text);
  };
  visit(sf);
  return new Set([...closures].filter((name) => !others.has(name)));
}

const isConst = (node: ts.VariableDeclaration): boolean => (node.parent.flags & ts.NodeFlags.Const) !== 0;
