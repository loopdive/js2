// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The select-stage refusals of a class on the Prepared whole-program path: what its value path (`class-values.ts`)
 * does not take yet, refused by name before any body is lowered, so no unit is claimed and then withdrawn.
 *
 * - (#7488) A definition that runs code the value path does not (an `extends` clause, a decorator, a field's computed
 *   key; (#8159) a method's or an accessor's it evaluates) or (#7500) an exported class.
 * - (#7840) A class takes part in the value path when it has member units, a read of its binding, or is an expression.
 *   Such a class is refused when it is not a top-level declaration or a top-level or self-contained expression in a program's
 *   only source (#7842), off the standalone native lane, or for a member the path does not make yet: (#8336) a field
 *   `fieldRefusal` names, a static block, a private name, an async method, or a static method named `constructor`. A read of its
 *   binding must follow the class statement (its TDZ, #7842), and nothing may write it.
 * - (#7844) A class's constructor runs only under `new`: its function object's trampoline throws the TypeError on
 *   [[Call]] (§10.2.1 step 2, `liftTrampoline`), so any use of a class value is admitted, and a member reads its
 *   `new.target` (`this-binding.ts`). A member whose body lowering cannot take it is refused: one that uses `super` (the
 *   home object, with the extends work), (#7961) has a parameter its entry does not bind (`entryBindingRefusal`), reads
 *   `arguments`, or calls `eval` directly.
 */
import { ts } from "../../ts-api.js";
import { isNonReferenceName, isTypePosition, outermostParenthesized } from "../../shared/binding-writes.js";
import { ownArgumentsObjectUse } from "../analysis/ast-scope.js";
import { isDirectEvalCall } from "../../shared/body-references-own-this.js";
import { isMetaPropertyName, isNewTargetMeta } from "../../shared/new-target-reads.js";
import type { IrUnsupportedCode } from "../../shared/contracts/ir-preparation-failure.js";
import type { IrUnitInventory, IrUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import { classDefinitionExpressions, type ClassDefinitionExpression } from "./class-definition-expressions.js";
import { evaluatedKey, isClassMemberDeclaration, type ClassMemberDeclaration } from "./class-values.js";
import { findConstructorImplementation, isClassDefinition } from "../../shared/class-syntax.js";
import { isStaticElement } from "../../shared/class-field-syntax.js";
import type { IrClassId } from "../identity.js";
import { preparedBindingRewritten } from "../modules/module-binding-script-var.js";
import { entryBindingRefusal } from "../functions/parameter-entry-bindings.js";
import { selfContainedClass } from "./class-accessor-safety.js";
import { classHeritage, isDerivedConstructor } from "./derived-constructors.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";

const EVALUATED = {
  decorator: "a decorator",
  "computed-key": "a computed key",
} as const;

export interface ClassRefusal {
  readonly code: IrUnsupportedCode;
  readonly detail: string;
}

/** A class refusal and the class it is located at (its constructor unit). */
export interface LocatedClassRefusal {
  readonly node: ts.ClassLikeDeclaration;
  readonly refusal: ClassRefusal;
}

type EvaluatingExpression = ClassDefinitionExpression & { readonly kind: keyof typeof EVALUATED };

/**
 * An expression the definition runs that no lowering takes: (#8159) the class's value evaluates the computed key of a
 * method or an accessor (`class-values.ts`) and (#8336) of a static field, not one of an instance field, and (#8167)
 * its heritage, which `heritageRefusal` rules on.
 */
function runsCode(entry: ClassDefinitionExpression): entry is EvaluatingExpression {
  if (entry.kind === "implements" || entry.kind === "extends") return false;
  if (entry.kind !== "computed-key") return true;
  const evaluated = isClassMemberDeclaration(entry.member) || isStaticField(entry.member);
  return evaluatedKey(entry.name) !== undefined && !evaluated;
}

const isStaticField = (member: ts.ClassElement) => ts.isPropertyDeclaration(member) && isStaticElement(member);

const className = (node: ts.ClassLikeDeclaration) =>
  node.name?.text ?? (ts.isClassDeclaration(node) ? "<anonymous default class>" : "<anonymous class>");

/** (#7500) An exported class: its export is its value, which #7842 plans. */
const exported = (name: string): ClassRefusal => ({
  code: "class-export-unsupported",
  detail: `class ${name} is exported, and the Prepared path has no class value to export`,
});

/** (#7488, #7500) A class whose definition runs code, or an exported class declaration. */
export function classDefinitionRefusal(node: ts.ClassLikeDeclaration): ClassRefusal | undefined {
  const name = className(node);
  const entry = classDefinitionExpressions(node).find(runsCode);
  if (entry)
    return {
      code: "class-definition-evaluation",
      detail: `class ${name} evaluates ${EVALUATED[entry.kind]} at its definition, which no Prepared body lowers`,
    };
  // `export class C` aliases the export to the class's constructor callable, which no Prepared producer plans.
  if (
    ts.isClassDeclaration(node) &&
    node.name &&
    ts.getModifiers(node)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)
  )
    return exported(name);
  return undefined;
}

/** The class's constructor unit: explicit, or implicit (a root support unit when nothing else owns it). */
export function constructorUnit(inventory: IrUnitInventory, classId: IrClassId | undefined): IrUnitRecord | undefined {
  return inventory.allUnits.find(
    (unit) =>
      unit.lexicalOwnerId === classId &&
      (unit.kind === "class-constructor" || unit.kind === "class-implicit-constructor"),
  );
}

/** What the class value rules read of the program. */
export interface ClassValueProgram {
  readonly checker: ts.TypeChecker;
  readonly identity: IrPlanningIdentityContext;
  /** Closures are function objects: the standalone native lane (`source-dynamic-contracts.ts`). */
  readonly functionObjects: boolean;
}

/** (#7840) The first class of `file`, in source order, whose value the path does not make yet. */
export function classValueRefusal(program: ClassValueProgram, file: ts.SourceFile): LocatedClassRefusal | undefined {
  const classes: ts.ClassLikeDeclaration[] = [];
  const collect = (node: ts.Node): void => {
    if (isClassDefinition(node)) classes.push(node);
    ts.forEachChild(node, collect);
  };
  collect(file);
  // Another source (a literal eval's or `Function` site's text included) may read any class, which no rule here sees.
  const alone = program.identity.sourceFileBySourceId.size === 1;
  for (const node of classes) {
    const reads = bindingReads(program.checker, node);
    if (reads === undefined && alone) continue;
    const refusal = classRefusal(program, file, node, reads ?? { reads: [], written: false }, alone);
    if (refusal) return { node, refusal };
  }
  return undefined;
}

function classRefusal(
  program: ClassValueProgram,
  file: ts.SourceFile,
  node: ts.ClassLikeDeclaration,
  reads: ClassBindingReads,
  alone: boolean,
): ClassRefusal | undefined {
  const name = className(node);
  const unsupported = (detail: string): ClassRefusal => ({
    code: "class-value-unsupported",
    detail: `class ${name} ${detail}`,
  });
  const definition = classDefinitionRefusal(node);
  if (definition) return definition;
  if (!program.functionObjects) return unsupported("is a value only where functions are objects (standalone)");
  if (!alone) return unsupported("is in a program of more than one source, where another source may read it (#7842)");
  const placement = misplaced(node, program.identity);
  if (placement) return unsupported(`is ${placement}, where the Prepared path makes no class value yet (#7842)`);
  if (reads.reads.length > 0 && !program.identity.moduleInitUnitIdBySourceFile.has(file))
    return unsupported("is read in a script that runs no top-level code, which makes no class value");
  const member = node.members.map(memberRefusal).find(Boolean);
  if (member) return unsupported(`has ${member}, which the Prepared path does not define yet`);
  const heritage = heritageRefusal(program.checker, file, node);
  if (heritage) return unsupported(heritage);
  if (reads.written) return unsupported("has a binding the program writes (#7842)");
  const early = ts.isClassDeclaration(node) ? reads.reads.find((read) => !readsAfterDefinition(read, node)) : undefined;
  if (early)
    return unsupported(`is read before its definition may have run (\`${early.parent.getText()}\`, its TDZ: #7842)`);
  const inner =
    node.name && ts.isClassExpression(node)
      ? symbolReads(program.checker, program.checker.getSymbolAtLocation(node.name), node, node.name)[0]
      : undefined;
  if (inner)
    return unsupported(`reads its inner name binding (\`${inner.parent.getText()}\`), which is not made yet (#7842)`);
  // `export default C` exports the class value, the export #7842 plans (`export { C }` refuses at its specifier).
  return reads.reads.some((read) => ts.isExportAssignment(read.parent)) ? exported(name) : undefined;
}

/**
 * The reads of a class's value: a declaration's binding's, or the binding a class expression initializes, or the
 * expression itself in any other position. Undefined: the class takes no part in the value path (an unread
 * declaration without member units, which evaluates nothing observable).
 */
interface ClassBindingReads {
  readonly reads: readonly ts.Node[];
  readonly written: boolean;
}

function bindingReads(checker: ts.TypeChecker, node: ts.ClassLikeDeclaration): ClassBindingReads | undefined {
  const site = ts.isClassExpression(node) ? outermostParenthesized(node) : undefined;
  const name = ts.isClassDeclaration(node)
    ? node.name
    : site &&
        ts.isVariableDeclaration(site.parent) &&
        site.parent.initializer === site &&
        ts.isIdentifier(site.parent.name)
      ? site.parent.name
      : undefined;
  if (!name) return site ? { reads: [site], written: false } : membersOnly(node);
  const reads = symbolReads(checker, checker.getSymbolAtLocation(name), name.getSourceFile(), name);
  if (ts.isClassDeclaration(node) && reads.length === 0) return membersOnly(node);
  return { reads, written: preparedBindingRewritten(checker, name) };
}

const membersOnly = (node: ts.ClassLikeDeclaration): ClassBindingReads | undefined =>
  node.members.some((member) => isClassMemberDeclaration(member) || definesAtEvaluation(member)) || classHeritage(node)
    ? { reads: [], written: false }
    : undefined;

/**
 * (#8336) A member without a unit of its own that the class's evaluation defines: a static field. An instance field is
 * defined under `new` alone, so a class of instance fields that nothing reads still defines nothing; neither does a
 * private static field without an initializer, which nothing outside the class can observe.
 */
const definesAtEvaluation = (member: ts.ClassElement): boolean =>
  isStaticField(member) && !(ts.isPrivateIdentifier(member.name!) && !(member as ts.PropertyDeclaration).initializer);

function misplaced(node: ts.ClassLikeDeclaration, identity: IrPlanningIdentityContext): string | undefined {
  if (ts.isClassDeclaration(node))
    return ts.isSourceFile(node.parent) ? undefined : "declared inside a block or function";
  const owner = ts.findAncestor(node.parent, (ancestor) => ts.isFunctionLike(ancestor) || ts.isClassLike(ancestor));
  if (!owner) return;
  // The enclosing function can itself be a closure. Only the methods need
  // independent signatures. Verify the inventory before asking for a trampoline.
  if (
    ts.isFunctionLike(owner) &&
    selfContainedClass(node) &&
    node.members.every((member) => {
      const unit = identity.unitIdByDeclaration.get(member);
      return unit !== undefined && identity.terminalByUnitId.has(unit);
    })
  )
    return;
  return "defined inside a function or class";
}

/** A member the value path does not define yet; a TypeScript signature or index signature defines nothing. */
function memberRefusal(member: ts.ClassElement): string | undefined {
  if (ts.isSemicolonClassElement(member) || ts.isIndexSignatureDeclaration(member)) return undefined;
  if (ts.isPropertyDeclaration(member)) return fieldRefusal(member);
  if (ts.isClassStaticBlockDeclaration(member)) return "a static block";
  if (!ts.isMethodDeclaration(member) && !ts.isAccessor(member) && !ts.isConstructorDeclaration(member))
    return `a ${ts.SyntaxKind[member.kind]}`;
  if (!member.body) return undefined;
  if (ts.isConstructorDeclaration(member)) {
    // `static constructor() {}` is a static method whose key is "constructor", which has no name node to define by.
    if (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) return "a static method named `constructor`";
    const isParameterProperty = (parameter: ts.ParameterDeclaration) =>
      ts.getCombinedModifierFlags(parameter) & ts.ModifierFlags.ParameterPropertyModifier;
    if (member.parameters.some(isParameterProperty)) return "a parameter property";
  } else {
    if (ts.isPrivateIdentifier(member.name)) return "a private name";
    if (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Async) return "an async method";
    // (#8159) The inventory owns a function made in a computed key by the class, which is no unit to lift it in.
    if (evaluatedKey(member.name) && holds(member.name, ts.isFunctionLike))
      return "a computed key that makes a function";
  }
  return bodyRefusal(member);
}

/**
 * (#8336) A field the value path does not define (`class-fields.ts`): a private name or an auto-accessor (their own
 * steps), a computed key that makes a function (as a method's, #8159), an initializer with a `super` property (the
 * home object) or a direct `eval`, and an instance field of a derived class whose constructor calls `super(…)` at
 * more than one site, each of which would define the fields.
 */
function fieldRefusal(field: ts.PropertyDeclaration): string | undefined {
  if (ts.isPrivateIdentifier(field.name)) return "a private name";
  if (ts.getCombinedModifierFlags(field) & ts.ModifierFlags.Accessor) return "an auto-accessor";
  const isStatic = isStaticElement(field);
  if (evaluatedKey(field.name) && holds(field.name, ts.isFunctionLike)) return "a computed key that makes a function";
  if (!field.initializer) return undefined;
  if (anyNode(field.initializer, (node) => node.kind === ts.SyntaxKind.SuperKeyword))
    return "a `super` reference in a field initializer";
  if (anyNode(field.initializer, isDirectEvalCall)) return "a direct `eval` call in a field initializer";
  const code = isStatic ? undefined : findConstructorImplementation(field.parent);
  if (code && isDerivedConstructor(code) && superCalls(code) > 1)
    return "an instance field of a derived class whose constructor has more than one `super(…)` call";
  return undefined;
}

/** The `super(…)` call sites of a constructor. */
function superCalls(code: ts.ConstructorDeclaration): number {
  let count = 0;
  anyNode(code, (node) => {
    if (node.kind === ts.SyntaxKind.SuperKeyword && ts.isCallExpression(node.parent)) count++;
    return false;
  });
  return count;
}

/**
 * (#7844) What a member unit's body lowering (`lowerFunctionAstToIr`) refuses, refused here first so the unit is never
 * claimed: (#7961) a parameter its entry does not bind (`entryBindingRefusal`), a `super` reference (its
 * [[HomeObject]] comes with the extends work, #7488), an `arguments` use (a member's frame takes no entry count, so
 * `arguments.length` is refused with the rest, `arguments-object.ts`), and a direct `eval` (a program with a literal
 * eval site is refused above, so any other has no eval provider).
 */
function bodyRefusal(member: ClassMemberDeclaration): string | undefined {
  const parameter = entryBindingRefusal(member.parameters, member.body!);
  if (parameter) return parameter;
  const derived = derivedConstructorRefusal(member);
  if (derived) return derived;
  if (ownArgumentsObjectUse(member) !== "none") return "an `arguments` use";
  if (holds(member, isDirectEvalCall)) return "a direct `eval` call";
  return undefined;
}

/** Whether the member's code, nested functions and arrows included (a nested class's not), holds a node `test` accepts. */
function holds(member: ts.Node, test: (node: ts.Node) => boolean): boolean {
  const visit = (child: ts.Node): boolean =>
    test(child) || (!ts.isClassLike(child) && (ts.forEachChild(child, visit) ?? false));
  return ts.forEachChild(member, visit) ?? false;
}

/**
 * A read that runs after the class statement. Inside the class's own body, every read does (its code runs only once
 * the class exists) except (#8159) one in a computed key or (#8167) the heritage, which the definition itself
 * evaluates. Outside the body, a read does when it is in a later top-level statement and not inside a function
 * declaration, which hoisting may call earlier.
 */
function readsAfterDefinition(read: ts.Node, declaration: ts.ClassDeclaration): boolean {
  if (ts.findAncestor(read, (ancestor) => ancestor === declaration))
    return ![...declaration.members.map((member) => member.name), ...(declaration.heritageClauses ?? [])].some(
      (evaluated) =>
        evaluated &&
        (ts.isComputedPropertyName(evaluated) || ts.isHeritageClause(evaluated)) &&
        ts.findAncestor(read, (ancestor) => ancestor === evaluated),
    );
  if (ts.findAncestor(read, ts.isFunctionDeclaration)) return false;
  const statement = ts.findAncestor(read, (ancestor) => ts.isSourceFile(ancestor.parent))!;
  return statement.pos >= declaration.end;
}

/**
 * The reads of `symbol` under `root` but `exclude` (its declaring name). The `target` of a `new.target` is no read of the
 * class, though the checker resolves it to the enclosing one.
 */
function symbolReads(
  checker: ts.TypeChecker,
  symbol: ts.Symbol | undefined,
  root: ts.Node,
  exclude: ts.Identifier,
): ts.Identifier[] {
  const reads: ts.Identifier[] = [];
  const visit = (child: ts.Node): void => {
    if (
      ts.isIdentifier(child) &&
      child !== exclude &&
      !isTypePosition(child) &&
      !isNonReferenceName(child) &&
      !isMetaPropertyName(child) &&
      checker.getSymbolAtLocation(child) === symbol
    )
      reads.push(child);
    ts.forEachChild(child, visit);
  };
  visit(root);
  return reads;
}

/**
 * (#8167) The `super` and `this` uses a member's lowering takes: a derived constructor's own `super(…)` call and its
 * own `this`, read through its record (`derived-constructors.ts`). A spread argument of that call, a `super`
 * property (the home object), a `super` or `this` inside a nested function or arrow of a derived constructor (its
 * record is no capture), and any other `super` are refused.
 */
function derivedConstructorRefusal(member: ClassMemberDeclaration): string | undefined {
  const derived = isDerivedConstructor(member);
  const ownCall = (node: ts.Node) => ts.isCallExpression(node.parent) && node.parent.expression === node;
  const nested = (node: ts.Node) => ts.findAncestor(node.parent, ts.isFunctionLike) !== member;
  if (holds(member, (node) => node.kind === ts.SyntaxKind.SuperKeyword && (!derived || !ownCall(node) || nested(node))))
    return "a `super` reference other than a derived constructor's own `super(…)` call (#8167)";
  const spread = (node: ts.Node) =>
    node.kind === ts.SyntaxKind.SuperKeyword && (node.parent as ts.CallExpression).arguments.some(ts.isSpreadElement);
  if (holds(member, spread)) return "a spread argument in `super(…)` (#8167)";
  if (derived && holds(member, (node) => node.kind === ts.SyntaxKind.ThisKeyword && nested(node)))
    return "a closure over a derived constructor's `this` (#8167)";
  return undefined;
}

/** The realm's `Object`: the one built-in heritage whose [[Construct]] for a derived new.target is the new object. */
const OBJECT_HERITAGE = "Object";

/**
 * (#8167) A heritage the class value does not take: one that makes a function (the inventory owns it by the class),
 * a realm built-in other than `Object` (its instances are no ordinary objects), and a program that reads `new.target`,
 * which a parent's [[Construct]] would answer as itself (the construct record names the callee alone). `undefined`
 * and any other non-constructor is ClassDefinitionEvaluation's TypeError at run time.
 */
function heritageRefusal(
  checker: ts.TypeChecker,
  file: ts.SourceFile,
  node: ts.ClassLikeDeclaration,
): string | undefined {
  const heritage = classHeritage(node);
  if (!heritage) return undefined;
  if (anyNode(heritage, (child) => ts.isFunctionLike(child) || ts.isClassLike(child)))
    return "has a heritage that makes a function, which no unit lifts (#8167)";
  if (heritage.kind === ts.SyntaxKind.NullKeyword) return undefined;
  if (ts.isIdentifier(heritage) && heritage.text !== OBJECT_HERITAGE) {
    const declarations = checker.getSymbolAtLocation(heritage)?.declarations ?? [];
    if (declarations.length > 0 && declarations.every((declaration) => declaration.getSourceFile().isDeclarationFile))
      return `extends the realm global \`${heritage.text}\`, whose instances the Prepared path does not make (#8167)`;
  }
  if (anyNode(file, isNewTargetMeta))
    return "is in a program that reads `new.target`, which `super(…)` does not pass on yet (#8167)";
  return undefined;
}

/** Whether `root` or any node under it, nested functions and classes included, is one `test` accepts. */
function anyNode(root: ts.Node, test: (node: ts.Node) => boolean): boolean {
  const visit = (child: ts.Node): boolean => test(child) || (ts.forEachChild(child, visit) ?? false);
  return visit(root);
}
