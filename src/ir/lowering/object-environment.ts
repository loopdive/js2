// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Object Environment Records (§9.1.1.2) of `with` statements on the Prepared lane, whose binding object is any
 * dynamic value. A reference in a `with` body resolves when it runs (§9.1.2.1 GetIdentifierReference): each enclosing
 * record's HasProperty, innermost first, then the binding the name has past them, which the ordinary lowering
 * resolves statically in the scope at the outermost consulted statement's entry. Every reference form a name can
 * take is lowered here once: GetValue, PutValue, a call (whose `this` is the record's binding object,
 * WithBaseObject), `typeof` and `delete`.
 *
 * Body code is sloppy (a `with` is an early error in strict code). A function expression, an arrow, or a method or
 * accessor of an object literal the body creates captures each record's binding object and runs in the same records
 * ({@link closureRecords}); any other function or class refuses (`objectEnvironmentBodyRefusal`).
 */
import { forEachChild, ts } from "../../ts-api.js";
import { bindsBelow } from "../analysis/ast-scope.js";
import { isInWithBody, isVarDeclarationList, preparedWithBindingName } from "../../shared/var-declaration-lists.js";
import { PREPARED_WITH_BINDING, PREPARED_WITH_OBJECT } from "../../shared/contracts/in-operator-helper.js";
import { isNonReferenceName, skipOuterExpressions } from "../../shared/binding-writes.js";
import { irBool } from "../numeric/boolean-brand.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { globalBindingProperty } from "../eval/literal-dynamic-code-lowering.js";
import { lowerUnresolvableRead } from "../functions/function-object-lowering.js";
import { JS_TAG_IDS } from "../js-tag-domain.js";
import { emitPreparedHasProperty } from "../objects/native-in.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { lowerReferenceForm, type CallableReference, type ReferenceFormHost } from "./reference-forms.js";
import { isFunctionScopeBoundary } from "../../shared/var-scopes.js";

/** One active record, the `with` statement's, and the scope its statement was entered with. */
export interface ObjectEnvironment<Scope> {
  readonly statement: ts.WithStatement;
  readonly bindingObject: IrValueId;
  readonly entryScope: Scope;
  readonly outer: ObjectEnvironment<Scope> | undefined;
}

/**
 * A resolved reference: `base` is the binding object of the innermost record whose object has the name, or undefined
 * where none has it (`inRecord` false) — also the call's `this` (§9.1.1.2.10 WithBaseObject); `past` is the scope the
 * name then resolves in.
 */
export interface ObjectEnvironmentReference<Scope> {
  readonly name: ts.Identifier;
  readonly key: IrValueId;
  readonly base: IrValueId;
  readonly inRecord: IrValueId;
  readonly past: Scope;
}

/**
 * What a reference past every consulted record lowers to. `lower` lowers an expression of the body (its name, or a
 * `typeof` or `delete` of it) in the `past` scope with no record active, as a dynamic value (every form here answers
 * one); `put` is that binding's PutValue. A name the resolver places on the global object (`globalFallback`) instead
 * resolves there: its property, else a ReferenceError, and a sloppy write creates it.
 *
 * The rest is ordinary lowering in the body's own scope: beside the shared forms' ({@link ReferenceFormHost}),
 * `construct` a `new` whose callee the records resolve as a read, `bindPattern` assigns the names of a `var` pattern,
 * and `deleteHelper` names the runtime [[Delete]] (refusing where there is none).
 */
export interface ObjectEnvironmentHost<Scope> extends ReferenceFormHost {
  readonly strict: boolean;
  readonly builder: IrFunctionBuilder;
  lower(expr: ts.Expression, past: Scope): IrValueId;
  put(name: ts.Identifier, value: IrValueId, past: Scope): void;
  bindPattern(pattern: ts.BindingPattern, value: IrValueId): void;
  globalFallback(name: ts.Identifier, past: Scope): boolean;
  construct(expr: ts.NewExpression): IrValueId;
  deleteHelper(expr: ts.DeleteExpression): string;
}

/** ToObject of the evaluated target (§14.11.2 step 3), the new record's binding object. */
export function bindingObjectOf(builder: IrFunctionBuilder, target: IrValueId): IrValueId {
  return builder.emitCall(irRuntimeFuncRef(PREPARED_WITH_OBJECT), [target], irDynamic())!;
}

/**
 * Why the body of `statement` cannot run under a record: a function a closure cannot carry the records into (a
 * declaration, which is hoisted out of the body, a generator, an async function) or a class, and a name
 * Array.prototype[@@unscopables] lists, which needs the record's unscopables check.
 */
export function objectEnvironmentBodyRefusal(statement: ts.WithStatement): string | undefined {
  let refusal: string | undefined;
  const visit = (node: ts.Node): void => {
    if (refusal !== undefined) return;
    if (isFunctionScopeBoundary(node) || ts.isClassLike(node)) {
      if (!carriesRecords(node)) refusal = "a declaration or class";
      else if (node.asteriskToken || node.modifiers?.some((m) => m.kind === ts.SyntaxKind.AsyncKeyword))
        refusal = "a generator or async function";
    } else if (ts.isIdentifier(node) && resolvesName(node) && !preparedWithBindingName(node.text))
      refusal = `"${node.text}" may be unscopable`;
    if (refusal === undefined) forEachChild(node, visit);
  };
  visit(statement.statement);
  return refusal;
}

/** Whether running the body resolves `name`: a reference, or the name of a `var` that is given a value (§14.3.2.1). */
function resolvesName(name: ts.Identifier): boolean {
  if (!isNonReferenceName(name)) return true;
  const { parent } = name;
  if (ts.isBindingElement(parent)) return parent.name === name;
  if (!ts.isVariableDeclaration(parent)) return false;
  const list = parent.parent;
  if (ts.isCatchClause(list) || !isVarDeclarationList(list)) return false;
  return parent.initializer !== undefined || ts.isForInStatement(list.parent) || ts.isForOfStatement(list.parent);
}

/** Whether `fn` is a closure the body creates where it stands: a function expression or a member of an object literal. */
function carriesRecords(fn: ts.Node): fn is ts.FunctionLikeDeclaration {
  return ts.isFunctionExpression(fn) || ts.isArrowFunction(fn) || ts.isObjectLiteralExpression(fn.parent);
}

/**
 * The scope name a record's binding object is bound under in its body, by the record's depth (outermost 0). A
 * closure the body creates captures it like any binding, and its body rebuilds the records ({@link closureRecords}).
 * No identifier can spell it.
 */
export function bindingObjectName(depth: number): string {
  return `%with${depth}`;
}

export function isBindingObjectName(name: string): boolean {
  return name.startsWith("%with");
}

/** The `with` statements whose bodies hold `node`, its functions crossed, outermost first. */
function enclosingWithStatements(node: ts.Node): ts.WithStatement[] {
  const statements: ts.WithStatement[] = [];
  for (let child = node, parent = node.parent; parent; child = parent, parent = child.parent)
    if (ts.isWithStatement(parent) && parent.statement === child) statements.unshift(parent);
  return statements;
}

/**
 * The records a closure's body runs in: one per `with` body that holds it, each binding object read from the capture
 * of {@link bindingObjectName}. A name past them resolves in `entryScope`, the closure's captures and parameters.
 */
export function closureRecords<Scope>(
  fn: ts.Node,
  entryScope: Scope,
  bindingObjectOf: (name: string) => IrValueId,
): ObjectEnvironment<Scope> | undefined {
  let environment: ObjectEnvironment<Scope> | undefined;
  enclosingWithStatements(fn).forEach((statement, depth) => {
    environment = {
      statement,
      bindingObject: bindingObjectOf(bindingObjectName(depth)),
      entryScope,
      outer: environment,
    };
  });
  return environment;
}

/** The binding a name has past `environment`'s records: the innermost record's entry scope that holds it. */
export function pastBinding<Binding>(
  environment: ObjectEnvironment<ReadonlyMap<string, Binding>> | undefined,
  name: string,
): Binding | undefined {
  for (let record = environment; record; record = record.outer) {
    const binding = record.entryScope.get(name);
    if (binding !== undefined) return binding;
  }
  return undefined;
}

/** The depth the next record in `environment` has. */
export function recordDepth<Scope>(environment: ObjectEnvironment<Scope> | undefined): number {
  let depth = 0;
  for (let record = environment; record; record = record.outer) depth++;
  return depth;
}

/**
 * The names `root`'s references resolve through `environment`'s records: no other lowering may read them from the
 * scope, which still holds their bindings past the records.
 */
export function consultingNames<Scope>(root: ts.Node, environment: ObjectEnvironment<Scope>): ReadonlySet<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node) && !isNonReferenceName(node) && referenceRecords(node, environment).length > 0)
      names.add(node.text);
    forEachChild(node, visit);
  };
  visit(root);
  return names;
}

/**
 * The records a reference form's name consults, innermost first (outer parentheses skipped): none for an operand that
 * is no name, and none past a closer `let`, `const`, class or catch binding, which answers it.
 */
export function referenceRecords<Scope>(
  operand: ts.Expression,
  environment: ObjectEnvironment<Scope>,
): readonly ObjectEnvironment<Scope>[] {
  const name = skipOuterExpressions(operand);
  const records: ObjectEnvironment<Scope>[] = [];
  if (!ts.isIdentifier(name)) return records;
  for (let record: ObjectEnvironment<Scope> | undefined = environment; record; record = record.outer) {
    if (bindsBelow(name, record.statement)) break;
    records.push(record);
  }
  return records;
}

/**
 * The reference a name operand makes through the records it consults, or undefined where it consults none. Each
 * record's HasProperty runs now, innermost first.
 */
export function resolveReferenceOperand<Scope>(
  operand: ts.Expression,
  environment: ObjectEnvironment<Scope>,
  builder: IrFunctionBuilder,
): ObjectEnvironmentReference<Scope> | undefined {
  const records = referenceRecords(operand, environment);
  if (records.length === 0) return undefined;
  const name = skipOuterExpressions(operand) as ts.Identifier;
  const key = builder.emitBox(builder.emitStringConst(name.text), irDynamic(JS_TAG_IDS.String));
  const lookup = (i: number): IrValueId =>
    i === records.length
      ? builder.emitDynUndefined()
      : builder.emitIfElseValue(
          builder.emitCall(irRuntimeFuncRef(PREPARED_WITH_BINDING), [records[i]!.bindingObject, key], irBool())!,
          () => records[i]!.bindingObject,
          () => lookup(i + 1),
          irDynamic(),
        );
  const base = lookup(0);
  const inRecord = builder.emitUnary("i32.eqz", builder.emitTagTest(base, JS_TAG_IDS.Undefined), irBool());
  return { name, key, base, inRecord, past: records[records.length - 1]!.entryScope };
}

/** GetBindingValue rechecks presence after the unscopables getter, without resolving the name again. */
function readRecord<Scope>(ref: ObjectEnvironmentReference<Scope>, host: ObjectEnvironmentHost<Scope>): IrValueId {
  const { builder } = host;
  return builder.emitIfElseValue(
    emitPreparedHasProperty(builder, ref.base, ref.key),
    () => builder.emitDynMemberGet(ref.base, ref.key),
    () => (host.strict ? lowerUnresolvableRead(ref.name.text, builder) : builder.emitDynUndefined()),
    irDynamic(),
  );
}

/** GetValue: the binding object's property, else the binding past the records. */
export function getObjectEnvironmentValue<Scope>(
  ref: ObjectEnvironmentReference<Scope>,
  host: ObjectEnvironmentHost<Scope>,
): IrValueId {
  const { builder } = host;
  return builder.emitIfElseValue(
    ref.inRecord,
    () => readRecord(ref, host),
    () => {
      const global = globalObjectOf(ref, host);
      if (global === undefined) return host.lower(ref.name, ref.past);
      return builder.emitIfElseValue(
        emitPreparedHasProperty(builder, global, ref.key),
        () => builder.emitDynMemberGet(global, ref.key),
        () => lowerUnresolvableRead(ref.name.text, builder),
        irDynamic(),
      );
    },
    irDynamic(),
  );
}

/** PutValue: the binding object's [[Set]], else the binding past the records, else a global property. */
export function putObjectEnvironmentValue<Scope>(
  ref: ObjectEnvironmentReference<Scope>,
  value: IrValueId,
  host: ObjectEnvironmentHost<Scope>,
): void {
  const { builder, strict } = host;
  /** Strict code throws a ReferenceError where `object` lost the property, or the global object has none (§6.2.5.6). */
  const set = (object: IrValueId, present: IrValueId | undefined): void => {
    if (strict && present !== undefined)
      builder.emitIfStmt({
        cond: builder.emitUnary("i32.eqz", present, irBool()),
        then: builder.collectBodyInstrs(() => lowerUnresolvableRead(ref.name.text, builder)),
        else: [],
      });
    builder.emitDynMemberSet(object, ref.key, value, !strict);
  };
  builder.emitIfStmt({
    cond: ref.inRecord,
    // SetMutableBinding performs the second HasProperty even in sloppy code (observable on a Proxy).
    then: builder.collectBodyInstrs(() => set(ref.base, emitPreparedHasProperty(builder, ref.base, ref.key))),
    else: builder.collectBodyInstrs(() => {
      const global = globalObjectOf(ref, host);
      if (global === undefined) host.put(ref.name, value, ref.past);
      else set(global, strict ? emitPreparedHasProperty(builder, global, ref.key) : undefined);
    }),
  });
}

/** `typeof name`: the property's type, else the ordinary `typeof` past the records (no ReferenceError). */
export function typeofObjectEnvironmentValue<Scope>(
  expr: ts.TypeOfExpression,
  ref: ObjectEnvironmentReference<Scope>,
  host: ObjectEnvironmentHost<Scope>,
): IrValueId {
  const { builder } = host;
  const typeOf = (object: IrValueId) =>
    builder.emitBox(builder.emitDynTypeof(builder.emitDynMemberGet(object, ref.key)), irDynamic(JS_TAG_IDS.String));
  return builder.emitIfElseValue(
    ref.inRecord,
    () => builder.emitBox(builder.emitDynTypeof(readRecord(ref, host)), irDynamic(JS_TAG_IDS.String)),
    () => {
      const global = globalObjectOf(ref, host);
      if (global === undefined) return host.lower(expr, ref.past);
      return builder.emitIfElseValue(
        emitPreparedHasProperty(builder, global, ref.key),
        () => typeOf(global),
        () => builder.emitBox(builder.emitStringConst("undefined"), irDynamic(JS_TAG_IDS.String)),
        irDynamic(),
      );
    },
    irDynamic(),
  );
}

/** `delete name` (§9.1.1.2.7 DeleteBinding): the binding object's [[Delete]], else the ordinary delete past it. */
export function deleteObjectEnvironmentBinding<Scope>(
  expr: ts.DeleteExpression,
  ref: ObjectEnvironmentReference<Scope>,
  deleteHelper: string,
  host: ObjectEnvironmentHost<Scope>,
): IrValueId {
  const { builder } = host;
  const remove = (object: IrValueId) =>
    builder.emitBox(
      builder.emitCall(irRuntimeFuncRef(deleteHelper), [object, ref.key], irBool())!,
      irDynamic(JS_TAG_IDS.Boolean),
    );
  return builder.emitIfElseValue(
    ref.inRecord,
    () => remove(ref.base),
    () => {
      const global = globalObjectOf(ref, host);
      return global === undefined ? host.lower(expr, ref.past) : remove(global);
    },
    irDynamic(),
  );
}

function globalObjectOf<Scope>(
  ref: ObjectEnvironmentReference<Scope>,
  host: ObjectEnvironmentHost<Scope>,
): IrValueId | undefined {
  return host.globalFallback(ref.name, ref.past)
    ? globalBindingProperty(host.builder, ref.name.text, irDynamic()).target
    : undefined;
}

/**
 * A reference form whose name the active records resolve: the name read, assigned, updated, called, constructed, or
 * the operand of `typeof` or `delete`. `undefined` for any other expression, which lowers as usual.
 */
export function lowerObjectEnvironmentExpression<Scope>(
  expr: ts.Expression,
  environment: ObjectEnvironment<Scope>,
  host: ObjectEnvironmentHost<Scope>,
): IrValueId | undefined {
  const resolve = (operand: ts.Expression) => resolveReferenceOperand(operand, environment, host.builder);
  // `new` gets its callee through the identifier read above.
  if (ts.isNewExpression(expr) && referenceRecords(expr.expression, environment).length > 0)
    return host.construct(expr);
  if (ts.isTypeOfExpression(expr)) {
    const ref = resolve(expr.expression);
    return ref && typeofObjectEnvironmentValue(expr, ref, host);
  }
  if (ts.isDeleteExpression(expr)) {
    const ref = resolve(expr.expression);
    return ref && deleteObjectEnvironmentBinding(expr, ref, host.deleteHelper(expr), host);
  }
  return lowerReferenceForm(expr, (operand) => carrier(resolve(operand), host), host);
}

/**
 * (§14.3.2.1) A `var` list under the records, a statement's or a `for` head's: its bindings are hoisted past the
 * records, and each initializer is a PutValue to the name the records resolve. `false` for a lexical list, and for one
 * in a function the body creates, which declares its own `var`s no record answers.
 */
export function lowerObjectEnvironmentVarList<Scope>(
  list: ts.VariableDeclarationList,
  environment: ObjectEnvironment<Scope>,
  host: ObjectEnvironmentHost<Scope>,
): boolean {
  if (!isVarDeclarationList(list) || !isInWithBody(list)) return false;
  for (const { name, initializer } of list.declarations) {
    if (!initializer) continue;
    if (!ts.isIdentifier(name)) {
      host.bindPattern(name, host.operand(initializer));
      continue;
    }
    const ref = resolveReferenceOperand(name, environment, host.builder)!;
    putObjectEnvironmentValue(ref, host.operand(initializer), host);
  }
  return true;
}

/**
 * The PutValue of a name the records resolve, its reference resolved now (an assignment target, a for-in or for-of
 * head); undefined for an operand that consults no record.
 */
export function objectEnvironmentPut<Scope>(
  operand: ts.Expression,
  environment: ObjectEnvironment<Scope>,
  host: ObjectEnvironmentHost<Scope>,
): ((value: IrValueId) => void) | undefined {
  const ref = resolveReferenceOperand(operand, environment, host.builder);
  return ref && ((value) => putObjectEnvironmentValue(ref, value, host));
}

/** A resolved reference as the shared forms take it (`reference-forms.ts`). */
function carrier<Scope>(
  ref: ObjectEnvironmentReference<Scope> | undefined,
  host: ObjectEnvironmentHost<Scope>,
): CallableReference | undefined {
  return (
    ref && {
      base: ref.base,
      read: () => getObjectEnvironmentValue(ref, host),
      write: (value) => putObjectEnvironmentValue(ref, value, host),
    }
  );
}
