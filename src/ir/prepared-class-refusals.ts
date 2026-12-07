// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The select-stage refusals of a class on the Prepared whole-program path: what its value path (`class-values.ts`)
 * does not take yet, refused by name before any body is lowered, so no unit is claimed and then withdrawn.
 *
 * - (#7488) A definition that runs code (an `extends` clause, a computed key that is not a literal, a decorator), or
 *   (#7500) an exported class whose export is not its value (#7842: `exportsClassValues`).
 * - (#7840) A class takes part in the value path when it has member units, a read of its binding, or is an expression.
 *   Such a class is refused when it is not a top-level declaration or an expression in top-level code of a program's
 *   only source, off the standalone native lane, or for a member the path does not make yet: an accessor (#7841), a
 *   field, a static block, a private name, or a generator or async method. (#7842) A read of its binding must follow
 *   the class statement (its TDZ), and a read of its inner name binding must be one the outer binding stands in for.
 * - (#7844) A class's constructor runs only under `new`: its function object's trampoline throws the TypeError on
 *   [[Call]] (§10.2.1 step 2, `liftTrampoline`), so any use of a class value is admitted, and a member reads its
 *   `new.target` (`this-binding.ts`). A member whose body lowering cannot take it is refused: one that uses `super` (the
 *   home object, with the extends work), has a parameter list that is not simple (§15.1.3), uses `arguments`, or calls
 *   `eval` directly.
 */
import { ts } from "../ts-api.js";
import { isNonReferenceName, outermostParenthesized } from "../shared/binding-writes.js";
import { ownArgumentsObjectUse } from "./analysis/ast-scope.js";
import { isSimpleParameterList } from "../shared/is-strict-function.js";
import { isDirectEvalCall } from "../shared/body-references-own-this.js";
import { isMetaPropertyName } from "../shared/new-target-reads.js";
import type { IrUnsupportedCode } from "../shared/contracts/ir-preparation-failure.js";
import type { IrUnitInventory, IrUnitRecord } from "../shared/contracts/ir-unit-inventory.js";
import { classDefinitionExpressions, type ClassDefinitionExpression } from "./class-definition-expressions.js";
import { isClassMemberDeclaration } from "./class-values.js";
import { hasStaticModifier, isClassDefinition, isStaticCtorMethod } from "../shared/class-syntax.js";
import { propertyKeyFunctionName } from "../shared/named-evaluation.js";
import type { IrClassId } from "./identity.js";
import { preparedBindingRewritten } from "./module-binding-script-var.js";
import type { IrPlanningIdentityContext } from "./planning-identity.js";
import { localExportSpecifiers } from "./module-init-plan.js";

const EVALUATED = {
  decorator: "a decorator",
  extends: "its extends clause",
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

/**
 * A key that evaluates nothing. Syntactic on purpose: `[('x')]` and `[-1]` evaluate nothing either, and are still
 * refused, because admitting them means evaluating expressions here, which is the lowering this rule stands in for.
 */
function isLiteralKey(expression: ts.Expression): boolean {
  return (
    ts.isStringLiteral(expression) || ts.isNumericLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)
  );
}

type EvaluatingExpression = ClassDefinitionExpression & { readonly kind: keyof typeof EVALUATED };

function runsCode(entry: ClassDefinitionExpression): entry is EvaluatingExpression {
  if (entry.kind === "implements") return false;
  return entry.kind !== "computed-key" || !isLiteralKey(entry.expression);
}

const className = (node: ts.ClassLikeDeclaration) =>
  node.name?.text ?? (ts.isClassDeclaration(node) ? "<anonymous default class>" : "<anonymous class>");

const isExported = (node: ts.ClassLikeDeclaration): boolean =>
  (ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export) !== 0;

/** (#7488) A class whose definition runs code. */
export function classDefinitionRefusal(node: ts.ClassLikeDeclaration): ClassRefusal | undefined {
  const entry = classDefinitionExpressions(node).find(runsCode);
  return entry
    ? {
        code: "class-definition-evaluation",
        detail: `class ${className(node)} evaluates ${EVALUATED[entry.kind]} at its definition, which no Prepared body lowers`,
      }
    : undefined;
}

/**
 * (#7842) Whether a class's export is its value, the carrier global of its binding's home (`exportsAsValue`): on the
 * carrier-export projection where classes are values, in a program of one source (another may be a module whose
 * export is not the entry's).
 */
export function exportsClassValues(program: ClassValueProgram): boolean {
  return program.functionObjects && program.carrierExports && program.identity.sourceFileBySourceId.size === 1;
}

/** (#7500) A class declaration the `export` modifier exports, where its export is not its value. */
export function classExportRefusal(program: ClassValueProgram, node: ts.ClassDeclaration): ClassRefusal | undefined {
  return isExported(node) && !exportsClassValues(program)
    ? {
        code: "class-export-unsupported",
        detail: `class ${className(node)} is exported where its export is not its value (carrier exports, one source)`,
      }
    : undefined;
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
  /** (#7842) The entry's exports are carrier globals (`exportCarrierProjection`). */
  readonly carrierExports: boolean;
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
  // (#7842) A declaration a local `export { … }` names is exported as its binding's value, as one the modifier marks.
  const listed = new Set(
    file.statements.flatMap((statement) => localExportSpecifiers(statement)?.map((entry) => entry.localName) ?? []),
  );
  const exported = (node: ts.ClassLikeDeclaration) =>
    isExported(node) || (ts.isClassDeclaration(node) && node.name !== undefined && listed.has(node.name.text));
  for (const node of classes) {
    const reads = bindingReads(program.checker, node, exported(node));
    if (reads === undefined && alone) continue;
    const refusal = classRefusal(program, file, node, reads ?? { reads: [], written: false, exported: false }, alone);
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
  if (!alone)
    return unsupported("is in a program of more than one source, where another source may read it (a #7842 follow-up)");
  const placement = misplaced(node);
  if (placement)
    return unsupported(`is ${placement}, where the Prepared path makes no class value yet (a #7842 follow-up)`);
  if ((reads.reads.length > 0 || reads.exported) && !program.identity.moduleInitUnitIdBySourceFile.has(file))
    return unsupported(
      "is read or exported in a source whose top level runs no statement, so no module-init makes its value",
    );
  const member = node.members.map((element) => memberRefusal(program.identity, element)).find(Boolean);
  if (member) return unsupported(`has ${member}, which the Prepared path does not define yet`);
  const early = ts.isClassDeclaration(node) ? reads.reads.find((read) => !readsAfterDefinition(read, node)) : undefined;
  if (early)
    return unsupported(
      `is read before its definition may have run (\`${early.parent.getText()}\`, its TDZ: the Prepared path throws no ReferenceError)`,
    );
  const inner = innerNameRead(program.checker, node, reads);
  if (inner)
    return unsupported(
      `reads its inner name binding (\`${inner.parent.getText()}\`), which is not made yet (a #7842 follow-up)`,
    );
  // `export default C` exports the value of an expression, which the Prepared path makes for no binding (functions
  // included); `export { C as default }` exports the binding.
  return reads.reads.some((read) => ts.isExportAssignment(read.parent))
    ? {
        code: "class-export-unsupported",
        detail: `class ${name} is exported by \`export default ${name}\`, an expression's value the Prepared path does not export`,
      }
    : undefined;
}

/**
 * (#7842) A read of the class's inner name binding (§15.7.14 step 4.a: immutable, initialized at the definition) that
 * the outer binding does not stand in for: any in a named class expression, and in a declaration whose outer binding
 * the program writes, a read (or write) in its body.
 */
function innerNameRead(
  checker: ts.TypeChecker,
  node: ts.ClassLikeDeclaration,
  reads: ClassBindingReads,
): ts.Node | undefined {
  if (ts.isClassExpression(node))
    return node.name && symbolReads(checker, checker.getSymbolAtLocation(node.name), node, node.name)[0];
  return reads.written ? reads.reads.find((read) => ts.findAncestor(read, (up) => up === node)) : undefined;
}

/**
 * The reads of a class's value: a declaration's binding's, or the binding a class expression initializes, or the
 * expression itself in any other position; (#7842) and whether the declaration is exported, by its modifier or a
 * local `export { … }`. Undefined: the class takes no part in the value path (an unread, unexported declaration without
 * member units, which evaluates nothing observable).
 */
interface ClassBindingReads {
  readonly reads: readonly ts.Node[];
  readonly written: boolean;
  readonly exported: boolean;
}

function bindingReads(
  checker: ts.TypeChecker,
  node: ts.ClassLikeDeclaration,
  exported: boolean,
): ClassBindingReads | undefined {
  const site = ts.isClassExpression(node) ? outermostParenthesized(node) : undefined;
  const name = ts.isClassDeclaration(node)
    ? node.name
    : site &&
        ts.isVariableDeclaration(site.parent) &&
        site.parent.initializer === site &&
        ts.isIdentifier(site.parent.name)
      ? site.parent.name
      : undefined;
  const unread =
    exported || node.members.some(isClassMemberDeclaration) ? { reads: [], written: false, exported } : undefined;
  if (!name) return site ? { reads: [site], written: false, exported } : unread;
  const reads = symbolReads(checker, checker.getSymbolAtLocation(name), name.getSourceFile(), name);
  if (ts.isClassDeclaration(node) && reads.length === 0) return unread;
  return { reads, written: preparedBindingRewritten(checker, name), exported };
}

/** Where the class is, when that is not a top-level declaration or an expression outside every function. */
function misplaced(node: ts.ClassLikeDeclaration): string | undefined {
  if (ts.isClassDeclaration(node))
    return ts.isSourceFile(node.parent) ? undefined : "declared inside a block or function";
  const owner = ts.findAncestor(node.parent, (ancestor) => ts.isFunctionLike(ancestor) || ts.isClassLike(ancestor));
  return owner ? "defined inside a function or class" : undefined;
}

/** A member the value path does not define yet; a TypeScript signature or index signature defines nothing. */
function memberRefusal(identity: IrPlanningIdentityContext, member: ts.ClassElement): string | undefined {
  if (ts.isSemicolonClassElement(member) || ts.isIndexSignatureDeclaration(member)) return undefined;
  if (ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) return "an accessor (#7841)";
  if (ts.isPropertyDeclaration(member)) return "a field";
  if (ts.isClassStaticBlockDeclaration(member)) return "a static block";
  if (!ts.isMethodDeclaration(member) && !ts.isConstructorDeclaration(member)) return `a ${ts.SyntaxKind[member.kind]}`;
  if (!member.body) return undefined;
  // (#7841) TypeScript parses `static constructor() {}` as a constructor; it is a static method named "constructor".
  if (isStaticCtorMethod(member)) return "a static method named `constructor`";
  if (ts.isConstructorDeclaration(member))
    return member.parameters.some(
      (parameter) => ts.getCombinedModifierFlags(parameter) & ts.ModifierFlags.ParameterPropertyModifier,
    )
      ? "a parameter property"
      : (bodyRefusal(member) ?? unitless(identity, member));
  if (ts.isPrivateIdentifier(member.name)) return "a private name";
  // (#7842) `static ['prototype']() {}`: DefineMethodProperty throws on the class's non-configurable `prototype`, which
  // the define on a function object's own properties (`js.object.define-function-data`) does not check.
  if (hasStaticModifier(member) && propertyKeyFunctionName(member.name) === "prototype")
    return "a static method keyed `prototype` (a TypeError at its definition)";
  if (member.asteriskToken) return "a generator method";
  if (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Async) return "an async method";
  return bodyRefusal(member) ?? unitless(identity, member);
}

/**
 * (#7844) What a member unit's body lowering (`lowerFunctionAstToIr`) refuses, refused here first so the unit is never
 * claimed: a parameter list that is not simple (§15.1.3), a `super` reference (its [[HomeObject]] comes with the
 * extends work, #7488), (#7841) any `arguments` use (a member unit takes no argument count: `functionArgumentsFrame`
 * serves function declarations and expressions only, so even `arguments.length` would refuse), and a direct `eval`
 * (a program with a literal eval site is refused above, so any other has no eval provider).
 */
function bodyRefusal(member: ts.MethodDeclaration | ts.ConstructorDeclaration): string | undefined {
  if (!isSimpleParameterList(member.parameters)) return "a parameter list that is not simple";
  if (holds(member, (node) => node.kind === ts.SyntaxKind.SuperKeyword)) return "a `super` reference (#7488)";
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

const unitless = (identity: IrPlanningIdentityContext, member: ts.ClassElement): string | undefined => {
  const unitId = identity.unitIdByDeclaration.get(member);
  return unitId && identity.terminalByUnitId.has(unitId)
    ? undefined
    : "a member the unit inventory gives no unit of its own (a nested class's members are units only in its bounded shape, `isBoundedPreparedNestedOrdinaryClass`; a #7842 follow-up)";
};

/**
 * A read that runs after the class statement: inside the class's own body (whose code runs only after the class
 * exists), or in a later top-level statement outside every function declaration, which may run earlier when hoisted.
 */
function readsAfterDefinition(read: ts.Node, declaration: ts.ClassDeclaration): boolean {
  if (ts.findAncestor(read, (ancestor) => ancestor === declaration)) return true;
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
