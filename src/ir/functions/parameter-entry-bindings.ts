// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7926, #7928) The parameters a dynamic function binds in its entry on the Prepared path (§10.2.11 step 26): a
// default, and a binding pattern over a dynamic argument, left to right; which lists the entry lowering takes; the
// conditional that takes a default. from-ast owns the initializer's lowering, the pattern's and the scope.
import { emitBindingReferenceError } from "../realm/throw-reference-error.js";
import { ts } from "../../ts-api.js";
import { identifierWritesOf } from "../../shared/binding-writes.js";
import { readsPendingName } from "../bindings/binding-evaluation-order.js";
import { collectReferencedIdentifiers } from "../analysis/ast-scope.js";
import type { IrFunctionBuilder } from "../builder.js";
import { isFunctionLocalDeclaration } from "./function-declaration-values.js";
import { declaresOverNonSimpleParameters, parameterNames } from "./function-hoisting.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import type { IrClosureSignature, IrType, IrValueId } from "../nodes.js";
import { demoteToLegacy } from "../outcomes.js";
import { isFunctionScopeBoundary } from "../../shared/var-scopes.js";

/** A parameter its function binds in the entry: its raw argument, and the type the entry binds it at. */
export interface PendingParameterBinding {
  readonly parameter: ts.ParameterDeclaration;
  readonly rawValue: IrValueId;
  readonly tdzDefault?: string;
  readonly type: IrType;
}

/**
 * (#8383) §15.1.5 ExpectedArgumentCount, a function's `length`, counts the parameters before the first one with a
 * default and before the rest parameter.
 */
export const endsExpectedArguments = (parameter: ts.ParameterDeclaration): boolean =>
  parameter.initializer !== undefined || parameter.dotDotDotToken !== undefined;

/**
 * A parameter whose binding evaluates code: a default, (#8383) a rest parameter (its Array is made), or a pattern
 * over a dynamic argument (its reads are [[Get]]s, its elements have defaults). These bind in the entry, in order; a
 * pattern over a typed argument reads fields only.
 */
function bindsInEntry(parameter: ts.ParameterDeclaration, type: IrType): boolean {
  return endsExpectedArguments(parameter) || (!ts.isIdentifier(parameter.name) && type.kind === "dynamic");
}

type Parameters = readonly (ts.ParameterDeclaration | ts.VariableDeclaration)[];

/**
 * §10.2.11 step 26 binds the formals left to right, so an expression in a parameter (a default, or a pattern
 * element's key or default) that names a binding not yet initialized, its own included, reads it in its TDZ: a
 * ReferenceError. Whether one of the `names` is read so, but for the `direct` defaults.
 */
function readsInTdz(parameters: Parameters, names: Iterable<string>, direct?: ReadonlyMap<ts.Node, string>): boolean {
  const uninitialized = new Set(names);
  return parameters.some((parameter) =>
    readsPendingName(parameter.name, direct?.has(parameter) ? undefined : parameter.initializer, uninitialized),
  );
}

/** The parameters whose whole default is the name of one not yet bound, with that name: each throws where it is taken. */
function directDefaults(parameters: Parameters): ReadonlyMap<ts.Node, string> {
  const direct = new Map<ts.Node, string>();
  parameters.forEach(({ name, initializer }, index) => {
    if (!ts.isIdentifier(name) || !initializer || !ts.isIdentifier(initializer)) return;
    if (parameterNames(parameters.slice(index)).has(initializer.text)) direct.set(parameters[index]!, initializer.text);
  });
  return direct;
}

/** What the reads that a parameter list makes of its parameters before their binding need. */
export interface TdzReads {
  /** The parameter each direct default names. */
  readonly defaults: ReadonlyMap<ts.Node, string>;
  /** (#9742) The parameters that live in a cell from the list's start on, which each read of them checks. */
  readonly checked: ReadonlySet<ts.ParameterDeclaration>;
}

/** The TDZ reads of an all-dynamic entry; undefined where one has no lowering. Nothing writes a `checked` parameter. */
function dynamicTdzReads(parameters: readonly ts.ParameterDeclaration[], body: ts.Node): TdzReads | undefined {
  const defaults = directDefaults(parameters);
  const checked = new Set(
    parameters.filter(
      ({ name }) =>
        ts.isIdentifier(name) &&
        readsInTdz(parameters, [name.text], defaults) &&
        !writesAny([name.text], [...parameters, body]),
    ),
  );
  const others = parameterNames(parameters.filter((parameter) => !checked.has(parameter)));
  return readsInTdz(parameters, others, defaults) ? undefined : { defaults, checked };
}

const refuseTdzRead = (funcName: string): never =>
  demoteToLegacy("param-shape-rejected", `ir/from-ast: a parameter reads a binding in its TDZ (${funcName})`);

/** The TDZ reads of the parameters of `fn`, any of which is refused in an entry that is not `dynamic`. */
export function parameterTdzReads(
  { parameters, body }: Pick<ts.FunctionLikeDeclaration, "parameters" | "body">,
  funcName: string,
  dynamic: boolean,
): TdzReads {
  if (dynamic) return dynamicTdzReads(parameters, body!) ?? refuseTdzRead(funcName);
  refuseTdzReads(parameters, funcName);
  return { defaults: new Map(), checked: new Set() };
}

/** Refuse every TDZ read of `parameters` before they are bound. */
export function refuseTdzReads(parameters: Parameters, funcName: string): void {
  if (readsInTdz(parameters, parameterNames(parameters))) refuseTdzRead(funcName);
}

/** The binding of `parameter` in its function's entry; undefined where it is bound as it comes. */
export function entryBinding(
  parameter: ts.ParameterDeclaration,
  rawValue: IrValueId,
  type: IrType,
  { defaults, checked }: TdzReads,
): PendingParameterBinding | undefined {
  if (!bindsInEntry(parameter, type) && !checked.has(parameter)) return undefined;
  return { parameter, rawValue, type, tdzDefault: defaults.get(parameter) };
}

/**
 * (#8490) A write in the parameter list to a parameter without storage of its own: one a closure shares, whose cell the
 * body's entry makes, has none while the list is bound.
 */
export function refuseParameterListWrite(target: ts.Identifier, funcName: string): void {
  if (ts.findAncestor(target, (node) => (ts.isBlock(node) ? "quit" : ts.isParameter(node))))
    demoteToLegacy(
      "param-shape-rejected",
      `ir/from-ast: a parameter list writes its parameter "${target.text}" (${funcName})`,
    );
}

/**
 * A closure in the parameter list that names a parameter the function writes. A written parameter a closure shares
 * lives in a cell the body's entry makes (`sharedStorage`), after the list is bound, so a closure made in the list has no
 * binding to share with the body. By name, as the TDZ rule is: a write of a shadowing binding only costs a refusal.
 */
function listClosureSharesWrittenParameter(parameters: readonly ts.ParameterDeclaration[], body: ts.Block): boolean {
  const captured = new Set<string>();
  const capture = (node: ts.Node): void => {
    if (isFunctionScopeBoundary(node)) collectReferencedIdentifiers(node, captured);
    else ts.forEachChild(node, capture);
  };
  parameters.forEach(capture);
  const shared = [...parameterNames(parameters)].filter((name) => captured.has(name));
  return shared.length > 0 && writesAny(shared, [...parameters, body]);
}

/** Whether code of `nodes` writes a binding of one of the `names`. */
function writesAny(names: readonly string[], nodes: readonly ts.Node[]): boolean {
  const writes = (node: ts.Node): boolean =>
    identifierWritesOf(node).some((write) => names.includes(write.target.text)) ||
    ts.forEachChild(node, writes) === true;
  return nodes.some(writes);
}

/**
 * (#7961) What the entry of an all-dynamic function does not bind of `parameters`, by name: for a function whose
 * refusal is the program's, not an abort body (a class member, `prepared-class-refusals.ts`), asked before its body
 * is lowered.
 */
export function entryBindingRefusal(
  parameters: readonly ts.ParameterDeclaration[],
  body: ts.Block,
): string | undefined {
  if (parameters.some((parameter) => parameter.questionToken)) return "an optional parameter";
  if (!dynamicTdzReads(parameters, body)) return "a parameter that reads a binding in its TDZ";
  if (listClosureSharesWrittenParameter(parameters, body))
    return "a closure in its parameters that shares a written parameter";
  return declaresOverNonSimpleParameters(parameters, body.statements.filter(isFunctionLocalDeclaration))
    ? "a function declaration named as a parameter of a list that is not simple"
    : undefined;
}

/**
 * A dynamic binding's value where its initializer is the default (a parameter, §10.2.11 step 26; a pattern element,
 * §14.3.3.3): `lowerInitializer` runs, in place, exactly when `raw` is undefined.
 */
export function lowerDynamicDefault(
  builder: IrFunctionBuilder,
  raw: IrValueId,
  lowerInitializer: () => IrValueId,
): IrValueId {
  const missing = builder.emitTagTest(raw, JS_TAG_IDS.Undefined);
  return builder.emitIfElseValue(missing, lowerInitializer, () => raw, builder.typeOf(raw));
}

/**
 * The all-dynamic contract: its defaults are any expression, evaluated in the body's entry, so only a typed
 * signature's numeric default suffix is re-derived from the source.
 */
export function isDynamicClosureSignature(signature: IrClosureSignature): boolean {
  return signature.returnType?.kind === "dynamic" && signature.params.every((param) => param.kind === "dynamic");
}

/** A supplied value skips the initializer. On undefined, a direct read always throws here. */
export function checkedParameterValue(builder: IrFunctionBuilder, raw: IrValueId, name: string): IrValueId {
  const cond = builder.emitTagTest(raw, JS_TAG_IDS.Undefined);
  const then = builder.collectBodyInstrs(() => emitBindingReferenceError(builder, name, true));
  builder.emitIfStmt({ cond, then, else: [] });
  return raw;
}
