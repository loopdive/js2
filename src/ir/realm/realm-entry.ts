// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8781) The Test262 host's private entry for a new realm, a name no program binds: `$262.createRealm` takes the
 * realm's global object from `__js2wasm_create_realm()` (`scripts/test262-fyi-runtime.js`) where `typeof` says the
 * entry is a function, as `$262.detachArrayBuffer` calls `__js2wasm_detach_array_buffer`. Where the Script calls
 * `$262.createRealm` n times, the entry is one and the module holds n copies of the realm
 * (`backend/wasmgc/program/realm-copies.ts`), the entry's k-th call answering the k-th copy's global object. Where it
 * calls it nowhere, `typeof` folds to "undefined": the stand-in is the program's, and the entry's call is not.
 */
import { listUnder } from "../../shared/contracts/list-under.js";
import { ts } from "../../ts-api.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { VM_FILE } from "../../shared/contracts/node-library-files.js";
import { REALM_CODE_FILE } from "../../shared/contracts/realm-code-file.js";
import { CREATE_REALM_ENTRY } from "../program/host-realm-entry.js";
import { FUNCTION_REALM_MASK } from "../../shared/contracts/realm-brands.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";

const counts = new WeakMap<ts.SourceFile, number>();

/** The proposal's constructor, each of whose objects has a realm (`src/stdlib/shadow-realm`). */
export const SHADOW_REALM = "ShadowRealm";
const isShadowRealm = (expression: ts.Expression): boolean => {
  const node = skipOuterExpressions(expression);
  if (ts.isIdentifier(node)) return node.text === SHADOW_REALM;
  const isMember = ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);
  return isMember && literalFieldName(node) === SHADOW_REALM;
};

/** What a call or `new` calls, and its arguments. */
export type Given = readonly [ts.Expression, readonly ts.Expression[]];

/** The target and the arguments of `Reflect.construct(target, [...])`; none where the source does not spell the list. */
export function constructedByReflect(node: ts.Node): Given | undefined {
  if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return undefined;
  const { expression } = node;
  if (!ts.isPropertyAccessExpression(expression) || expression.name.text !== "construct") return undefined;
  const [target, list] = node.arguments ?? [];
  if (!target || !list) return undefined;
  return [target, ts.isArrayLiteralExpression(list) ? list.elements : []];
}

/** What `node` constructs: the target of a `Reflect.construct`, the callee of a `new`. */
const constructedBy = (node: ts.Node): ts.Expression | undefined =>
  constructedByReflect(node)?.[0] ?? (ts.isNewExpression(node) ? node.expression : undefined);

/** A call `$262.createRealm(…)`. */
const callsCreateRealm = (node: ts.Node): boolean =>
  ts.isCallExpression(node) &&
  ts.isPropertyAccessExpression(node.expression) &&
  node.expression.name.text === "createRealm" &&
  ts.isIdentifier(node.expression.expression) &&
  node.expression.expression.text === "$262";

/**
 * The realms `file` makes, where it names the entry: each `$262.createRealm(…)` call site as often as the source calls
 * the function it stands in, and once per element of a list a `for`-`of` around it walks, up to the most realms a
 * function can name. A call past the copies (also in another loop or by a callback) stops, `realm-copies.ts`. None
 * elsewhere.
 */
export function realmCopyCount(file: ts.SourceFile): number {
  let count = counts.get(file);
  if (count === undefined) {
    count = countRealmSites(file);
    counts.set(file, count);
  }
  return count;
}

/** The private Node module, and the Script beside a program's modules, carry the count of calls found in others. */
function givenCount(node: ts.Node): number | undefined {
  if (
    !ts.isCallExpression(node) ||
    !ts.isIdentifier(node.expression) ||
    node.expression.text !== CREATE_REALM_ENTRY ||
    ![VM_FILE, REALM_CODE_FILE].includes(node.getSourceFile().fileName) ||
    node.arguments.length !== 1
  )
    return;
  const [arg] = node.arguments;
  return arg && ts.isNumericLiteral(arg) ? Number(arg.text) : undefined;
}

/** The same call and loop analysis for the host's createRealm and the sites of a Node module. */
export function countRealmSites(file: ts.SourceFile, vmSites?: ReadonlySet<ts.Node>): number {
  const sites: ts.Node[] = [];
  let given: number | undefined;
  const calls = new Map<string, ts.Node[]>();
  const lists = new Map<string, number>();
  const namesShadowRealm = file.text.includes(SHADOW_REALM);
  const shadowRealms = new Set<string>();
  const constructions: [ts.Node, ts.Expression][] = [];
  let names = false;
  const visit = (node: ts.Node): void => {
    names ||= ts.isIdentifier(node) && (node.text === CREATE_REALM_ENTRY || node.text === SHADOW_REALM);
    const constructed = namesShadowRealm ? constructedBy(node) : undefined;
    if (constructed) constructions.push([node, constructed]);
    if (vmSites ? vmSites.has(node) : callsCreateRealm(node)) sites.push(node);
    else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      given ??= givenCount(node);
      listUnder(calls, node.expression.text, node);
    } else if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      const length = listLength(node.initializer);
      if (length !== undefined) lists.set(node.name.text, length);
      if (node.initializer && isShadowRealm(node.initializer)) shadowRealms.add(node.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  if (!vmSites && !names) return 0;
  const isOneOfThem = (made: ts.Expression) =>
    isShadowRealm(made) || (ts.isIdentifier(made) && shadowRealms.has(made.text));
  sites.push(...constructions.flatMap(([node, made]) => (isOneOfThem(made) ? [node] : [])));
  const runs = given ?? sites.reduce((sum, site) => sum + timesRun(site, { calls, lists }, new Set()), 0);
  // The proposal's constructor names the entry also where the source does not call it.
  return vmSites ? runs : Math.min(namesShadowRealm ? Math.max(runs, 1) : runs, FUNCTION_REALM_MASK);
}

/** What the count reads of the source, by name: the calls of each function, and the length of each list. */
interface NamedRuns {
  readonly calls: ReadonlyMap<string, readonly ts.Node[]>;
  readonly lists: ReadonlyMap<string, number>;
}

/** The elements of the list that `node` writes out. */
const listLength = (node: ts.Expression | undefined): number | undefined =>
  node && ts.isArrayLiteralExpression(node) && !node.elements.some(ts.isSpreadElement)
    ? node.elements.length
    : undefined;

/** How often `site` runs if each call of its function runs once; `within` are the functions being counted. */
function timesRun(site: ts.Node, named: NamedRuns, within: ReadonlySet<ts.Node>): number {
  const fn = ts.findAncestor(site, ts.isFunctionLike);
  const rounds = roundsAround(site, fn, named.lists);
  if (!fn || within.has(fn)) return rounds;
  const name = fn.name ?? (ts.isVariableDeclaration(fn.parent) ? fn.parent.name : undefined);
  const callers = (name && ts.isIdentifier(name) && named.calls.get(name.text)) || [];
  const inside = new Set([...within, fn]);
  return (
    rounds *
    Math.max(
      1,
      callers.reduce((sum, call) => sum + timesRun(call, named, inside), 0),
    )
  );
}

/** More copies than this for one site would make a large module of a loop that may well skip the site. */
const MAX_ROUNDS = 16;

/** The rounds that the `for`-`of` loops around `site`, inside `fn`, make over lists of the source. */
function roundsAround(site: ts.Node, fn: ts.Node | undefined, lists: NamedRuns["lists"]): number {
  let rounds = 1;
  for (let node = site; node.parent && node !== fn; node = node.parent) {
    const loop = node.parent;
    if (!ts.isForOfStatement(loop) || loop.statement !== node) continue;
    const walked = loop.expression;
    rounds *= Math.max(1, (ts.isIdentifier(walked) ? lists.get(walked.text) : listLength(walked)) ?? 1);
  }
  return Math.min(rounds, MAX_ROUNDS);
}

/**
 * Whether the program makes realms. Its built-ins are then reached through a copy's global object by name: its realm
 * stores those it reads as members of another object (`namesOfOtherRealms`), and holds the constructors
 * and methods it calls or constructs as values (`methodValueSurvey`, `source-plain-objects.ts`), whose
 * `ProgramObjects.makesRealms` tells the legalization (`crossesRealms`) that a value may be another realm's.
 */
export const makesRealms = (sourceFiles: readonly ts.SourceFile[]): boolean =>
  sourceFiles.some((file) => realmCopyCount(file) > 0);

/** The `typeof` of an unbound `id` that names the entry: a function in a Script that makes realms. */
export const createRealmEntryTypeof = (id: ts.Identifier): "function" | "undefined" | undefined =>
  id.text !== CREATE_REALM_ENTRY ? undefined : realmCopyCount(id.getSourceFile()) > 0 ? "function" : "undefined";

/**
 * The entry's call, in a Script that makes realms and without arguments: one helper call of the copy count, which the
 * legalization writes as the realm's entry.
 */
export function lowerCreateRealmCall(expr: ts.CallExpression, builder: IrFunctionBuilder): IrValueId {
  const count = realmCopyCount(expr.getSourceFile());
  if (count === 0 || (expr.arguments.length > 0 && givenCount(expr) !== count))
    demoteToLegacy("call-resolution-unsupported", `${CREATE_REALM_ENTRY} outside a $262.createRealm of its Script`);
  const copies = builder.emitConst({ kind: "i32", value: count }, irVal({ kind: "i32" }));
  return builder.emitCall(irRuntimeFuncRef(CREATE_REALM_ENTRY), [copies], irDynamic(JS_TAG_IDS.Object))!;
}
