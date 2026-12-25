// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { LITERAL_HOME, superBindings } from "../objects/super-references.js";
import { usesSuperProperty } from "../objects/super-syntax.js";
import { isBindingObjectName, pastBinding, type ObjectEnvironment } from "../lowering/object-environment.js";
import { forEachChild, ts } from "../../ts-api.js";
import { identifierValueSymbol, isNonReferenceName, varDeclaratorWrittenNames } from "../../shared/binding-writes.js";
import { isPrivateNameReference, privateNameDeclaration } from "../../shared/private-names.js";
import { argumentsObjectOwner, collectPatternBindingNames } from "../analysis/ast-scope.js";
import type { Encoding } from "../analysis/encoding.js";
import { storesBinding } from "../bindings/const-binding-writes.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { SlotStorage } from "../classes/sealed-shapes.js";
import { valueType } from "../classes/sealed-values.js";
import { classRecordName } from "../classes/class-record.js";
import { onPreparedDynamicLane } from "./function-object-lowering.js";
import type { IrFromAstResolver, ScopeBinding } from "../from-ast.js";
import { preparedBindingRewritten } from "../modules/module-binding-script-var.js";
import { asVal, irVal, irDynamic, type IrType, type IrValueId } from "../nodes.js";
import { demoteToLegacy, type IrUnsupportedCode } from "../outcomes.js";
import { bindInitializedCell, type EntryCell } from "./entry-lexical-cells.js";
import { forStatementOf, sharedStorage, type LocalDeclaration, type SharedStorage } from "./shared-bindings.js";
import { arrowInheritedBindings } from "./this-binding.js";
import { isDerivedConstructor, isInitializerCode } from "../../shared/class-syntax.js";
import {
  classInitializerCode,
  instanceInitializerName,
  type ClassInitializer,
} from "../classes/class-initializer-units.js";

export interface CaptureCellContext {
  readonly builder: IrFunctionBuilder;
  readonly scope: Map<string, ScopeBinding>;
  /** (#8135) The records of the `with` bodies the closure is created in, which hold the names they answer. */
  readonly objectEnvironment?: ObjectEnvironment<ReadonlyMap<string, ScopeBinding>>;
  readonly funcName: string;
  readonly resolver?: IrFromAstResolver;
}

/**
 * The value a slot, local or (#8984) mapped parameter holds: a slot's logical type, a local's, or (#7354 L0c) its
 * cell's content.
 */
export function heldType(binding: ScopeBinding): IrType | undefined {
  if (binding.kind === "slot") return binding.asType ?? binding.type;
  if (binding.kind === "mappedParameter") return binding.type;
  if (binding.kind !== "local") return undefined;
  if (binding.content) return valueType(binding.content);
  return binding.type.kind === "boxed" ? binding.type.inner : binding.type;
}

/** The type of a cell holding a value of `type`: a scalar, or (#7354 L0c) on the Prepared lane the dynamic value. */
function refCellInnerType(type: IrType, cx: CaptureCellContext): IrType | undefined {
  const scalar = asVal(type);
  if (scalar) return irVal(scalar);
  return type.kind === "dynamic" && onPreparedDynamicLane(cx.resolver) ? irDynamic() : undefined;
}

function requireCellInnerType(name: string, type: IrType, code: IrUnsupportedCode, cx: CaptureCellContext): IrType {
  return (
    refCellInnerType(type, cx) ??
    demoteToLegacy(code, `ir/from-ast: mutable closure capture "${name}" must be a primitive (${cx.funcName})`)
  );
}

/** What declaring a slot needs: the function's builder, and the resolver that names the carrier's storage. */
export type SlotContext = Pick<CaptureCellContext, "builder" | "resolver" | "funcName">;

/**
 * A slot of the dynamic value for `name`, the storage of a binding no function captures. A `bodyVar` marks it as that
 * body's own `var`, which a `var` declaration of the name writes. The caller emits its first write.
 */
export function declareDynamicSlot(
  name: string,
  bodyVar: ts.Block | undefined,
  cx: SlotContext,
): Extract<ScopeBinding, { kind: "slot" }> {
  const storage = cx.resolver?.resolveDynamic?.();
  if (!storage)
    demoteToLegacy("body-shape-rejected", `ir/from-ast: dynamic var '${name}' has no slot (${cx.funcName})`);
  const slotIndex = cx.builder.declareSlot(name, storage);
  return { kind: "slot", slotIndex, type: irVal(storage), asType: irDynamic(), ...(bodyVar ? { bodyVar } : {}) };
}

/** `name`'s local moves into a cell of its type, which this scope's later reads and writes go through. */
function bindCapturedLocal(name: string, cx: CaptureCellContext): void {
  const live = cx.scope.get(name);
  if (live?.kind !== "local" || live.type.kind === "boxed") return;
  const inner = refCellInnerType(live.type, cx);
  if (!inner) return;
  const cell = cx.builder.emitRefCellNew(live.value, inner);
  cx.scope.set(name, { kind: "local", value: cell, type: { kind: "boxed", inner } });
}

/** What tells whether the binding rule of {@link sharedStorage} holds: it is the Prepared lane's. */
export interface LaneContext {
  readonly checker?: ts.TypeChecker;
  readonly resolver?: IrFromAstResolver;
}

/**
 * (#8489) Bind `declaration`'s `name` to its `firstValue` as the functions inside that use it need it
 * ({@link sharedStorage}); answers whether one does. Only the Prepared lane decides it at the declaration.
 */
export function bindSharedLocal(
  declaration: LocalDeclaration,
  name: string,
  firstValue: () => IrValueId,
  cx: CaptureCellContext & LaneContext,
  stringEncoding?: Encoding,
): boolean {
  const storage = sharedStorageOf(declaration, cx);
  if (storage === undefined) return false;
  bindLocalAs(storage, name, firstValue(), cx, stringEncoding);
  return true;
}

/** (#9113) Whether nothing writes the binding `name` declares, so that a write of its text is another binding's. */
export function onlyNamesakesWritten(name: ts.BindingName, { checker, resolver }: LaneContext): boolean {
  return (
    onPreparedDynamicLane(resolver) &&
    checker !== undefined &&
    ts.isIdentifier(name) &&
    !preparedBindingRewritten(checker, name)
  );
}

/** Bind `name` to its first `value`, in a new cell or as the value each closure copies. */
export function bindLocalAs(
  storage: SharedStorage,
  name: string,
  value: IrValueId,
  cx: CaptureCellContext,
  stringEncoding?: Encoding,
): void {
  const type = cx.builder.typeOf(value);
  cx.scope.set(name, { kind: "local", value, type, ...(stringEncoding ? { stringEncoding } : {}) });
  if (storage === "copy") return;
  if (!refCellInnerType(type, cx))
    demoteToLegacy("body-shape-rejected", `ir/from-ast: a shared "${name}" has no cell for its type (${cx.funcName})`);
  bindCapturedLocal(name, cx);
}

/** {@link sharedStorage} of `declaration` on the Prepared lane; another lane decides it where a closure is made. */
export const sharedStorageOf = (declaration: LocalDeclaration, cx: LaneContext): SharedStorage | undefined =>
  cx.checker && onPreparedDynamicLane(cx.resolver) ? sharedStorage(declaration, cx.checker, cx.resolver) : undefined;

/** Move each parameter that needs a cell into one, at the entry of a body or of an arrow function's expression. */
export function bindSharedParameters(
  parameters: readonly ts.ParameterDeclaration[],
  cx: CaptureCellContext & LaneContext,
): void {
  for (const parameter of parameters)
    if (ts.isIdentifier(parameter.name) && sharedStorageOf(parameter, cx) === "cell")
      bindCapturedLocal(parameter.name.text, cx);
}

/**
 * The cell binding a closure's mutable capture of `name` passes. (#7354 L0c) On the Prepared lane it is the binding's
 * own, made where the binding is (`hoistedBodyNames`, `sharedStorage`): a cell made here, in a block or a loop body, would
 * not be the one the enclosing scope reads. Elsewhere the local moves into a cell here.
 */
export function mutableCaptureCell(
  name: string,
  code: IrUnsupportedCode,
  cx: CaptureCellContext,
): { value: IrValueId; type: Extract<IrType, { kind: "boxed" }> } {
  const live = cx.scope.get(name);
  if (live?.kind === "local" && live.type.kind !== "boxed" && !onPreparedDynamicLane(cx.resolver)) {
    requireCellInnerType(name, live.type, code, cx);
    bindCapturedLocal(name, cx);
  }
  const cell = bindingOf(name, cx);
  if (cell?.kind !== "local" || cell.type.kind !== "boxed")
    demoteToLegacy(code, `ir/from-ast: closure mutable capture "${name}" has no cell in scope (${cx.funcName})`);
  return { value: cell.value, type: cell.type };
}

/** The binding of `name` a closure created here captures: in scope, or (#8135) past the active records. */
function bindingOf(
  name: string,
  cx: Pick<CaptureAnalysisHost, "scope" | "objectEnvironment">,
): ScopeBinding | undefined {
  return cx.scope.get(name) ?? pastBinding(cx.objectEnvironment, name);
}

/** A function whose body may capture outer bindings. */
type CapturingFunction =
  | ts.FunctionDeclaration
  | ts.ArrowFunction
  | ts.FunctionExpression
  | ts.MethodDeclaration
  | ts.GetAccessorDeclaration
  | ts.SetAccessorDeclaration
  | ts.ConstructorDeclaration;

/**
 * Conservatively collect writes in the function-like enclosing a lifted closure. (#8489) With the `captured` symbols of
 * the closure's own references, a write of another binding of the same name is none, nor (#8490) is one in the head of
 * the `for` that declares it: it writes the next iteration's binding. The Prepared lane has the cell by now; the scan
 * stays so that a closure made before it (in a parameter list, over a written parameter) is refused and never copies a
 * value somebody writes later.
 */
function collectOuterWrites(
  fn: ClosureCode["owner"],
  captured?: { readonly symbols: ReadonlySet<ts.Symbol>; readonly checker: ts.TypeChecker },
): Set<string> {
  const writes = new Set<string>();
  let outer: ts.Node | undefined = fn.parent;
  while (
    outer &&
    !ts.isFunctionDeclaration(outer) &&
    !ts.isFunctionExpression(outer) &&
    !ts.isArrowFunction(outer) &&
    !ts.isMethodDeclaration(outer) &&
    !ts.isGetAccessorDeclaration(outer) &&
    !ts.isSetAccessorDeclaration(outer) &&
    !ts.isSourceFile(outer)
  ) {
    outer = outer.parent;
  }
  if (!outer || !("body" in outer) || !outer.body) return writes;
  const body = outer.body as ts.Node;
  // (#6992) Names declared so far, in source order: a later `var` declarator
  // with an initializer for one of them is a re-declaration, i.e. a write.
  const declared = new Set<string>();
  if ("parameters" in outer) {
    for (const p of (outer as ts.SignatureDeclaration).parameters) {
      for (const n of collectPatternBindingNames(p.name)) declared.add(n);
    }
  }
  const ofAnother = (id: ts.Identifier): boolean => {
    const symbol = captured && identifierValueSymbol(captured.checker, id);
    if (symbol === undefined) return false;
    const loop = symbol.valueDeclaration && forStatementOf(symbol.valueDeclaration);
    const inHead = loop !== undefined && !ts.findAncestor(id, (node) => node === loop.statement);
    return inHead || !captured!.symbols.has(symbol);
  };
  const visit = (node: ts.Node): void => {
    if (node === fn) return;
    if (ts.isIdentifier(node) && storesBinding(node) && !ofAnother(node)) writes.add(node.text);
    for (const id of varDeclaratorWrittenNames(node)) if (declared.has(id.text)) writes.add(id.text);
    if (ts.isVariableDeclaration(node)) for (const n of collectPatternBindingNames(node.name)) declared.add(n);
    forEachChild(node, visit);
  };
  forEachChild(body, visit);
  return writes;
}

/** Allocate shared storage before control flow can create an accessor capture. The Prepared lane asks `sharedStorage`. */
export function isCapturedByOrdinaryDescriptor(
  declaration: ts.VariableDeclaration | ts.BindingElement,
  { checker, resolver }: LaneContext,
): boolean {
  if (!checker || onPreparedDynamicLane(resolver) || !ts.isIdentifier(declaration.name)) return false;
  const symbol = checker.getSymbolAtLocation(declaration.name);
  if (!symbol) return false;
  let owner: ts.Node | undefined = declaration.parent;
  while (owner && !ts.isFunctionLike(owner) && !ts.isSourceFile(owner)) owner = owner.parent;
  if (!owner || !("body" in owner) || !owner.body) return false;
  let captured = false;
  const visit = (node: ts.Node, nested: boolean, descriptor: boolean): void => {
    if (captured) return;
    const isClosure = ts.isFunctionLike(node);
    const inDescriptor =
      descriptor ||
      ((ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)) &&
        ts.isObjectLiteralExpression(node.parent));
    if (nested && inDescriptor && ts.isIdentifier(node) && checker.getSymbolAtLocation(node) === symbol) {
      captured = true;
      return;
    }
    forEachChild(node, (child) => visit(child, nested || isClosure, inDescriptor));
  };
  visit(
    owner.body as ts.Node,
    false,
    (ts.isGetAccessorDeclaration(owner) || ts.isSetAccessorDeclaration(owner)) &&
      ts.isObjectLiteralExpression(owner.parent),
  );
  return captured;
}

function declaredInside(declaration: ts.Node, fn: ts.Node): boolean {
  for (let node = declaration.parent; node; node = node.parent) if (node === fn) return true;
  return false;
}

/**
 * Names read or written outside the closure, including those its descendants need. (#8385) A reference to a private name
 * reads its class's record.
 */
export function collectFreeBindings(roots: readonly ts.Node[], fn: ts.Node, checker: ts.TypeChecker | undefined) {
  const referenced = new Set<string>();
  const written = new Set<string>();
  const symbols = new Set<ts.Symbol>();
  const visit = (node: ts.Node, nested: boolean): void => {
    const privateName = isPrivateNameReference(node) && privateNameDeclaration(node);
    if (privateName && !declaredInside(privateName.members[0]!, fn))
      referenced.add(classRecordName(privateName.declaringClass));
    if (ts.isIdentifier(node) && !isNonReferenceName(node)) {
      // (#8900) No declaration binds an arguments object, so its owner tells whether it is `fn`'s, or an outer one's.
      const owner = node.text === "arguments" ? argumentsObjectOwner(node) : undefined;
      if (owner) {
        if (owner !== fn && !declaredInside(owner, fn)) referenced.add(node.text);
        return;
      }
      const symbol = checker && identifierValueSymbol(checker, node);
      const lexical = ts.SymbolFlags.Variable | ts.SymbolFlags.Function | ts.SymbolFlags.Class;
      // Descendants transport only proven free bindings. In this body an unresolved
      // name can still refer to a dynamically scoped outer binding.
      if (nested && (!symbol?.declarations?.length || !(symbol.flags & lexical))) return;
      if (symbol?.declarations?.some((declaration) => declaredInside(declaration, fn))) return;
      referenced.add(node.text);
      if (symbol) symbols.add(symbol);
      if (storesBinding(node)) written.add(node.text);
    }
    const descendant =
      nested ||
      ts.isFunctionDeclaration(node) ||
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) ||
      isInitializerCode(node);
    forEachChild(node, (child) => visit(child, descendant));
  };
  for (const root of roots) visit(root, false);
  return { referenced, written, symbols };
}

/** A captured outer binding of a closure or nested function, as the lifted body receives it. */
export interface NestedCapture {
  readonly name: string;
  /** Stored capture type. For a with-field this is the object receiver type. */
  readonly type: IrType;
  readonly mutable: boolean;
  readonly outerValue: IrValueId;
  /** (#9115) How the cell of a mutable capture holds its values. */
  readonly content?: SlotStorage;
  /** Rehydrate an invocation-time object-property binding, not a value snapshot. */
  readonly mappedParameter?: true;
  /** (#8477) The cell that says whether the binding of the capture before this one, of the same name, is initialized. */
  readonly initialized?: true;
  readonly withField?: { readonly name: string; readonly type: IrType };
}

/** The enclosing binding of a name: a local, a `with` field, a module global (no capture), or another kind. */
export type CaptureSource =
  | { readonly kind: "mappedParameter"; readonly cell: IrValueId; readonly type: IrType }
  | {
      readonly kind: "local";
      readonly value: IrValueId;
      readonly type: IrType;
      readonly content?: SlotStorage;
      readonly entry?: EntryCell;
    }
  | {
      readonly kind: "withField";
      readonly receiver: IrValueId;
      readonly receiverType: IrType;
      readonly field: string;
      readonly type: IrType;
    }
  | { readonly kind: "moduleGlobal" | "other" };

/** The enclosing binding a closure body's `name` reads, as the capture analysis sees it. */
function captureSource(binding: ScopeBinding | undefined, builder: IrFunctionBuilder): CaptureSource | undefined {
  if (binding?.kind === "mappedParameter")
    return { kind: "mappedParameter", cell: binding.cell, type: builder.typeOf(binding.cell) };
  if (binding?.kind === "withField") {
    const { receiver, name: field, type } = binding;
    return { kind: "withField", receiver, receiverType: builder.typeOf(receiver), field, type };
  }
  return binding?.kind === "local" || binding?.kind === "moduleGlobal" ? binding : binding && { kind: "other" };
}

/** What the capture analysis reads of the enclosing function. */
export interface CaptureAnalysisHost {
  readonly checker?: ts.TypeChecker;
  readonly resolver?: IrFromAstResolver;
  readonly funcName: string;
  readonly scope: ReadonlyMap<string, ScopeBinding>;
  readonly objectEnvironment?: CaptureCellContext["objectEnvironment"];
  readonly builder: IrFunctionBuilder;
}

/** (#8309) An object literal's method captures its home; a class's member takes its own in the class's record. */
const methodHome = (fn: CapturingFunction): readonly string[] =>
  ts.isObjectLiteralExpression(fn.parent) && usesSuperProperty(fn) ? [LITERAL_HOME] : [];

/** The names `fn`'s code reads that no identifier in it writes. */
function inheritedNames(fn: CapturingFunction, resolver: IrFromAstResolver | undefined): string[] {
  const names = isDerivedConstructor(fn) ? [instanceInitializerName(fn.parent as ts.ClassLikeDeclaration)] : [];
  if (ts.isArrowFunction(fn)) names.push(...arrowInheritedBindings(fn));
  if (onPreparedDynamicLane(resolver)) names.push(...(ts.isArrowFunction(fn) ? superBindings(fn) : methodHome(fn)));
  return names;
}

/**
 * Walk a closure / nested-function's parameter initializers and body, collecting identifiers that
 * reference outer-scope `local` bindings. Classifies each capture as
 * mutable (the body OR the outer writes to it) or read-only.
 *
 * Outer writes are conservatively detected by walking the entire
 * outer body — any identifier-LHS write to `name` upgrades it to
 * mutable, even if the closure body itself is read-only. This is the
 * safe-and-simple approach the legacy path uses too.
 */
export function analyseClosureCaptures(
  fn: CapturingFunction,
  host: CaptureAnalysisHost,
  orderedCaptureNames?: readonly string[],
): NestedCapture[] {
  const ownParams = new Set<string>();
  if (ts.isFunctionExpression(fn) && fn.name) ownParams.add(fn.name.text);
  for (const p of fn.parameters) {
    for (const name of collectPatternBindingNames(p.name)) ownParams.add(name);
  }

  const roots: ts.Node[] = fn.parameters.flatMap((p) => (p.initializer ? [p.initializer] : []));
  if (fn.body) roots.push(fn.body);
  return codeCaptures(
    { owner: fn, roots, ownParams, inherited: inheritedNames(fn, host.resolver) },
    host,
    orderedCaptureNames,
  );
}

/** (#8336) The outer bindings the closure of a nested class's initializer captures (`emitInitializerClosure`). */
export const initializerCaptures = (initializer: ClassInitializer, host: CaptureAnalysisHost): NestedCapture[] =>
  codeCaptures(
    { owner: initializer.node, roots: classInitializerCode(initializer), ownParams: new Set(), inherited: [] },
    host,
  );

/** The code a closure runs: its `roots`, whose declarations inside `owner` are its own, as its parameters are. */
interface ClosureCode {
  readonly owner: CapturingFunction | ts.ClassLikeDeclaration;
  readonly roots: readonly ts.Node[];
  readonly ownParams: ReadonlySet<string>;
  /** The names it reads that no identifier in it writes. */
  readonly inherited: readonly string[];
}

function codeCaptures(
  { owner, roots, ownParams, inherited }: ClosureCode,
  host: CaptureAnalysisHost,
  orderedCaptureNames?: readonly string[],
): NestedCapture[] {
  const { referenced, written, symbols } = collectFreeBindings(roots, owner, host.checker);
  for (const name of inherited) referenced.add(name);
  // (#8135) A closure in a `with` body carries the records' binding objects, and reads a name they answer past them.
  for (const name of host.scope.keys()) if (isBindingObjectName(name)) referenced.add(name);

  const { checker, resolver } = host;
  const outerWrites = collectOuterWrites(
    owner,
    checker && onPreparedDynamicLane(resolver) ? { symbols, checker } : undefined,
  );

  if (orderedCaptureNames) {
    validateExactCapturePlan(
      orderedCaptureNames,
      referenced,
      ownParams,
      (name) => {
        const source = captureSource(bindingOf(name, host), host.builder);
        return source === undefined ? undefined : source.kind === "local" ? "local" : "other";
      },
      host.funcName,
    );
  }

  const captures: NestedCapture[] = [];
  const captureOrder: Iterable<string> = orderedCaptureNames ?? referenced;
  for (const name of captureOrder) {
    if (ownParams.has(name)) continue;
    const binding = captureSource(bindingOf(name, host), host.builder);
    if (!binding) continue;
    if (binding.kind === "mappedParameter") {
      captures.push({ name, type: binding.type, mutable: false, outerValue: binding.cell, mappedParameter: true });
      continue;
    }
    if (binding.kind === "withField") {
      if (binding.receiverType.kind !== "object") {
        demoteToLegacy(
          "body-shape-rejected",
          `ir/from-ast: with binding "${name}" has a non-object receiver in ${host.funcName}`,
        );
      }
      captures.push({
        name,
        type: binding.receiverType,
        mutable: false,
        outerValue: binding.receiver,
        withField: { name: binding.field, type: binding.type },
      });
      continue;
    }
    // (#7130) A module-scope binding is a global, not an environment slot:
    // the lifted body reaches the same `__mod_` storage itself.
    if (binding.kind === "moduleGlobal") continue;
    if (binding.kind !== "local") {
      // A slot, a nested function's name or another non-local binding has no capture field.
      demoteToLegacy(
        "body-shape-rejected",
        `ir/from-ast: closure inside ${host.funcName} captures non-local binding "${name}": a slot or nested function has no capture field`,
      );
    }
    // If the local is already a refcell (a sibling closure boxed it),
    // the capture's logical type is the inner IrType — we deref on
    // read in `lowerClosureExpression`. #1926 — boxed.inner is already an
    // IrType, so use it directly (no irVal re-wrap).
    const logicalType: IrType = binding.type.kind === "boxed" ? binding.type.inner : binding.type;
    const isMutable = binding.type.kind === "boxed" || written.has(name) || outerWrites.has(name);
    captures.push({
      name,
      type: logicalType,
      mutable: isMutable,
      outerValue: binding.value,
      ...(binding.content && { content: binding.content }),
    });
    const initialized = binding.entry?.initialized;
    if (initialized !== undefined) {
      const type = host.builder.typeOf(initialized);
      captures.push({ name, type, mutable: false, outerValue: initialized, initialized: true });
    }
  }
  return captures;
}

/** An exact closure plan names exactly the locals the body captures. */
function validateExactCapturePlan(
  orderedNames: readonly string[],
  referencedNames: ReadonlySet<string>,
  ownParams: ReadonlySet<string>,
  lookup: (name: string) => "local" | "other" | undefined,
  funcName: string,
): void {
  const ordered = new Set(orderedNames);
  for (const name of referencedNames) {
    if (ownParams.has(name)) continue;
    const kind = lookup(name);
    if (kind !== undefined && (kind !== "local" || !ordered.has(name))) {
      // invariant (producer-promise): the prepared plan and the lowering disagree — a plan<->builder desync — #4502.
      throw new Error(`ir/from-ast: exact closure capture plan omitted binding "${name}" (${funcName})`);
    }
  }
  for (const name of orderedNames) {
    if (lookup(name) !== "local") {
      // invariant (producer-promise): the prepared exact proof promised this shape — #4502.
      throw new Error(`ir/from-ast: exact closure capture "${name}" is not a local in scope (${funcName})`);
    }
  }
}

/**
 * What a closure or a call of a nested function passes for `cap`, which {@link bindCapture} receives. The binding is the
 * one the analysis found: at a call, the name may mean another one. Nobody writes a capture that is not mutable, and a
 * mutable one that had no cell then gets it here (`mutableCaptureCell`).
 */
export function captureArgument(
  cap: NestedCapture,
  code: IrUnsupportedCode,
  cx: CaptureCellContext,
): { readonly value: IrValueId; readonly type: IrType } {
  const type = cx.builder.typeOf(cap.outerValue);
  return cap.mutable && type.kind !== "boxed"
    ? mutableCaptureCell(cap.name, code, cx)
    : { value: cap.outerValue, type };
}

/** {@link captureArgument} of each of `captures`, for a closure created in `cx`. */
export function captureArguments(
  captures: readonly NestedCapture[],
  cx: CaptureCellContext,
): { readonly types: readonly IrType[]; readonly values: readonly IrValueId[] } {
  const stored = captures.map((cap) => captureArgument(cap, "body-shape-rejected", cx));
  return { types: stored.map(({ type }) => type), values: stored.map(({ value }) => value) };
}

/**
 * The type in which a nested function receives `cap`. On the Prepared lane its parameters are a callable contract, which
 * has no cell: the function that declares it is refused, and not the whole program.
 */
export function captureParameterType({ name, mutable, type }: NestedCapture, cx: CaptureCellContext): IrType {
  if (!mutable) return type;
  if (onPreparedDynamicLane(cx.resolver))
    demoteToLegacy(
      "body-shape-rejected",
      `ir/from-ast: an annotated nested function shares the written "${name}" (${cx.funcName})`,
    );
  return { kind: "boxed", inner: requireCellInnerType(name, type, "body-shape-rejected", cx) };
}

/** Bind `cap`, received as `value`, in the scope of the function that captures it. */
export function bindCapture(
  cap: NestedCapture,
  value: IrValueId,
  type: IrType,
  scope: Map<string, ScopeBinding>,
): void {
  if (cap.mappedParameter) scope.set(cap.name, { kind: "mappedParameter", cell: value, type: irDynamic() });
  else if (cap.withField) scope.set(cap.name, { kind: "withField", receiver: value, ...cap.withField });
  else if (cap.initialized) bindInitializedCell(cap.name, value, scope);
  else scope.set(cap.name, { kind: "local", value, type, ...(cap.content && { content: cap.content }) });
}

/** Bind each captured field of a lifted closure before installing its own arguments binding. */
export function lowerClosureCaptureBindings(
  captures: readonly NestedCapture[],
  captureFieldTypes: readonly IrType[],
  selfV: IrValueId,
  builder: IrFunctionBuilder,
  scope: Map<string, ScopeBinding>,
): void {
  captures.forEach((cap, index) => {
    const type = captureFieldTypes[index]!;
    bindCapture(cap, builder.emitClosureCap(selfV, index, type), type, scope);
  });
}
