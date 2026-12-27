// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8336) The initializer units of a class value on the Prepared path: the code that adds its
 * private methods and accessors (#8385, `private-elements.ts`) and defines its fields (ClassFieldDefinitionEvaluation,
 * §15.7.10, and DefineField, §7.3.32), one unit for the instance elements and one for the static ones
 * (`class-instance-initializer`, `class-static-initializer`), made only where a class has them.
 *
 * An initializer is a method of its own: its scope is the class's, with a `this` and nothing of the constructor's, and
 * it is strict as all class code. So a unit is lowered from a synthetic function without a statement (`makeUnitSynthetic`)
 * and takes what `class-initializer-units.ts` says.
 *
 * (#8329) Only a top-level class declaration's initializers are units. A nested class's are closures of the code that
 * evaluates its definition ({@link emitInitializerClosure}), with the same contract and body, as its members are; its
 * function object's trampoline holds the instance one, or its derived constructor captures it.
 *
 * - The static unit runs at the end of the class's definition (§15.7.14 step 31, `class-values.ts`).
 * - The instance unit is InitializeInstanceElements (§7.3.34). A base class's [[Construct]] runs it before the
 *   constructor's code (§10.2.2 step 6), so its trampoline does (`function-declaration-values.ts`), and an implicit
 *   derived constructor's after its `super(...args)`; an explicit one runs it where `super(…)` returns (§13.3.7.1
 *   step 12, `derived-constructors.ts`).
 *
 * A field is its own data property, writable, enumerable and configurable, made by [[DefineOwnProperty]]
 * (CreateDataPropertyOrThrow): no setter of the prototype chain runs.
 */
import { ts } from "../../ts-api.js";
import {
  classHeritage,
  evaluatedKey,
  hasDecoratedMethod,
  initializerElements,
  isDecorated,
  isPrivateField,
  privateMethods,
  type ClassPlacement,
} from "../../shared/class-syntax.js";
import { isAnonymousFunctionDefinition } from "../../shared/named-evaluation.js";
import type { IrFunctionBuilder } from "../builder.js";
import type { ScopeBinding } from "../from-ast.js";
import {
  captureArguments,
  initializerCaptures,
  lowerClosureCaptureBindings,
  type CaptureAnalysisHost,
  type CaptureCellContext,
} from "../functions/closure-captures.js";
import { liftFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import { irDynamic, type IrValueId } from "../nodes.js";
import { elementKeyFunctionName } from "../objects/element-key.js";
import { recordSlot } from "../objects/realm-record.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { decoratedInitialValue, initializerList } from "./class-decorators.js";
import { classInitializerContract, classInitializerNames, type ClassInitializer } from "./class-initializer-units.js";
import { classRecordName } from "./class-record.js";
import { defineElement, fieldKeySlot, literalNameKey } from "./class-values.js";
import type { FrameScope } from "./derived-constructors.js";
import { runInitializerList } from "./extra-initializers.js";
import { addPrivateMethods } from "./private-elements.js";
import { addPrivateField } from "./private-fields.js";

/** The lowering of an initializer's source code in its body. */
export interface InitializerCode {
  /** A field initializer's value; an anonymous function whose key was evaluated takes `functionName`. */
  value(initializer: ts.Expression, functionName: IrValueId | undefined): IrValueId;
  /** A static block, whose `var` and lexical bindings are its own. */
  block(body: ts.Block): void;
}

/** The part of a lowering context an initializer closure's body has of its own. */
interface InitializerBody {
  readonly builder: IrFunctionBuilder;
  readonly scope: Map<string, ScopeBinding>;
  readonly funcName: string;
}

/**
 * (#8329) The initializer of a nested class as a callable: a closure of its unit's body ({@link emitClassInitializer})
 * over the bindings of `cx` its field initializers read. `codeIn` lowers its source code in that body.
 */
export function emitInitializerClosure(
  cx: LiftedFunctionHost & CaptureAnalysisHost & CaptureCellContext,
  initializer: ClassInitializer,
  codeIn: (body: InitializerBody) => InitializerCode,
): IrValueId {
  const signature = { params: classInitializerContract(initializer).params, returnType: irDynamic() };
  const captures = initializerCaptures(initializer, cx);
  const { types, values } = captureArguments(captures, cx);
  const funcName = `${cx.funcName}__${initializer.placement}_fields`;
  const parameters = classInitializerNames(initializer).map((name) => [name, irDynamic()] as const);
  const fill = (builder: IrFunctionBuilder, args: readonly IrValueId[], self?: IrValueId) => {
    const scope = new Map<string, ScopeBinding>(
      parameters.map(([name, type], index) => [name, { kind: "local", value: args[index]!, type }]),
    );
    lowerClosureCaptureBindings(captures, types, self!, builder, scope);
    emitClassInitializer(builder, initializer, scope, codeIn({ builder, scope, funcName }));
    return [builder.emitDynUndefined()];
  };
  const target = liftFunction(cx, funcName, parameters, [irDynamic()], fill, signature, types);
  return cx.builder.emitCallablePack(cx.builder.emitClosureNew(target, signature, types, values), signature);
}

/**
 * An initializer unit's body: (#8385) PrivateMethodOrAccessorAdd of its placement's private methods and accessors, then
 * DefineField of each of its fields on the receiver ((#8458) PrivateFieldAdd of a private one) and its static blocks, in
 * the source's order. (#10131) What the decorators of its methods added runs before the fields, what a field's added
 * after that field.
 */
export function emitClassInitializer(
  b: IrFunctionBuilder,
  { node, placement }: ClassInitializer,
  scope: FrameScope,
  code: InitializerCode,
): void {
  const receiver = scope.get("this")!.value!;
  const home = b.emitCoerceToExternref(receiver);
  const record = scope.get(classRecordName(node))?.value;
  if (placement === "instance" && privateMethods(node, placement).length > 0) addPrivateMethods(b, home, record!);
  // A derived class's `this` is any object its base constructor returns; a base class's is the one [[Construct]] made.
  const homeKind = placement === "instance" && classHeritage(node) ? "any" : "ordinary";
  const runAdded = (owner: ts.PropertyDeclaration | ClassPlacement) =>
    runInitializerList(b, initializerList(b, record!, owner), receiver);
  if (hasDecoratedMethod(node, placement)) runAdded(placement);
  for (const element of initializerElements(node, placement)) {
    if (ts.isClassStaticBlockDeclaration(element)) {
      code.block(element.body);
      continue;
    }
    const { name, initializer } = element;
    const key = evaluatedKey(name) && recordSlot(b, record!, fieldKeySlot(node, element));
    const names = key !== undefined && initializer && isAnonymousFunctionDefinition(initializer);
    const initial = initializer
      ? code.value(initializer, names ? elementKeyFunctionName(b, key) : undefined)
      : b.emitDynUndefined(JS_TAG_IDS.Undefined);
    const value = decoratedInitialValue(b, element, home, record, initial);
    if (isPrivateField(element)) addPrivateField(b, home, record!, element, value);
    else {
      const property = key === undefined ? literalNameKey(b, name) : b.emitCoerceToExternref(key);
      defineElement(b, home, property, { field: "value", value, enumerable: true }, homeKind);
    }
    if (isDecorated(element)) runAdded(element);
  }
}
