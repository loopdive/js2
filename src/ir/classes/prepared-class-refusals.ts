// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The select-stage refusals of a class on the Prepared whole-program path: what its value path (`class-values.ts`)
 * does not take yet, refused by name before any body is lowered, so no unit is claimed and then withdrawn.
 *
 * - (#7488) A definition that runs code the value path does not (a decorator) or (#7500) an entry's exported class where
 *   the program's exports present no value.
 * - (#7840) A class takes part in the value path when it has members with code, a read of its binding, or is an
 *   expression, or where its program has another source, which may read it. Such a class is refused in a program with
 *   dynamic code, whose text may read it (#7842), off the standalone native lane, or for a member the path does not
 *   make yet: (#8336) a field `fieldRefusal` names, a static block `memberRefusal` names, or a static method named
 *   `constructor`. (#8329) It may be anywhere: in a block, a function or another class. A read inside a
 *   nested class of its name must not be one its definition evaluates (its TDZ, #7842); any other read tests the
 *   binding, (#8825) a top-level declaration's or (#8925) its block's. Nothing may write the binding.
 * - (#7844) A class's constructor runs only under `new`: its function object's trampoline throws the TypeError on
 *   [[Call]] (§10.2.1 step 2, `liftTrampoline`), so any use of a class value is admitted, and a member reads its
 *   `new.target` (`this-binding.ts`). A member whose body lowering cannot take it is refused: one that uses `super` (the
 *   home object, with the extends work), (#7961) has a parameter its entry does not bind (`entryBindingRefusal`), reads
 *   `arguments`, or calls `eval` directly.
 */
import { partOf } from "../realm-library/program-parts.js";
import { ts } from "../../ts-api.js";
import { isResourceDeclarationList } from "../../shared/var-declaration-lists.js";
import { outermostParenthesized } from "../../shared/binding-writes.js";
import { materializesStableArguments, ownArgumentsObjectUse, readsOwnArgumentsEntry } from "../analysis/ast-scope.js";
import { isDirectEvalCall } from "../../shared/body-references-own-this.js";
import type { IrUnsupportedCode } from "../../shared/contracts/ir-preparation-failure.js";
import type { IrUnitInventory, IrUnitRecord } from "../../shared/contracts/ir-unit-inventory.js";
import { classDefinitionExpressions, directFunctionKey } from "./class-definition-expressions.js";
import { isClassMemberDeclaration, type ClassMemberDeclaration } from "./class-values.js";
import {
  classHeritage,
  isDerivedConstructor,
  evaluatedKey,
  isClassDefinition,
  isErasedField,
  isStaticElement,
} from "../../shared/class-syntax.js";
import { rejectsLiteralEvalText } from "../eval/literal-dynamic-code.js";
import { refersToPrivateName } from "../../shared/private-names.js";
import type { IrClassId } from "../identity.js";
import { isHeritageConstructor, realmConstructorId } from "../program/builtin-prototype-keys.js";
import { exportsClass, readsAfterDefinition, symbolReads } from "./class-binding-reads.js";
import { type DynamicImports, importingParts } from "../modules/dynamic-imports.js";
import { preparedBindingRewritten } from "../modules/module-binding-script-var.js";
import {
  exportLeavesProgram,
  exportsCarriers,
  type CarrierExportProgram,
} from "../functions/function-declaration-values.js";
import { entryBindingRefusal } from "../functions/parameter-entry-bindings.js";
import type { IrPlanningIdentityContext } from "../planning-identity.js";

export interface ClassRefusal {
  readonly code: IrUnsupportedCode;
  readonly detail: string;
}

/** A class refusal and the class it is located at (its constructor unit). */
export interface LocatedClassRefusal {
  readonly node: ts.ClassLikeDeclaration;
  readonly refusal: ClassRefusal;
}

const className = (node: ts.ClassLikeDeclaration) =>
  node.name?.text ?? (ts.isClassDeclaration(node) ? "<anonymous default class>" : "<anonymous class>");

/** (#7488) A class with a decorator, which its definition would run. */
export function classDefinitionRefusal(node: ts.ClassLikeDeclaration): ClassRefusal | undefined {
  const name = className(node);
  if (classDefinitionExpressions(node).some(({ kind }) => kind === "decorator"))
    return {
      code: "class-definition-evaluation",
      detail: `class ${name} evaluates a decorator at its definition, which no Prepared body lowers`,
    };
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
  /** The sources that are a literal eval's or `Function` site's text: what they read, no rule here sees. */
  readonly dynamicTexts: ReadonlySet<ts.SourceFile>;
  /** (#8894) What the program's `import()` calls load. */
  readonly imports: DynamicImports;
  /** (#8825) The program whose entry's exports may present a class value (`exportsCarriers`). */
  readonly carrierExports: CarrierExportProgram;
}

/** (#7840) The first class of `file`, in source order, whose value the path does not make yet. */
export function classValueRefusal(program: ClassValueProgram, file: ts.SourceFile): LocatedClassRefusal | undefined {
  const classes: ts.ClassLikeDeclaration[] = [];
  const collect = (node: ts.Node): void => {
    if (isClassDefinition(node)) classes.push(node);
    ts.forEachChild(node, collect);
  };
  collect(file);
  // (#8373) A realm library is a program of its own. An importer may read a class its own source only exports.
  const sources = partOf([...program.identity.sourceFileBySourceId.values()], file);
  const alone = sources.length === 1;
  for (const node of classes) {
    const reads = bindingReads(program, node);
    const exported = exportsClass(program.checker, node);
    if (reads === undefined && alone && !exported) continue;
    const refusal = classRefusal(program, sources, node, reads ?? { reads: [], written: false }, exported);
    if (refusal) return { node, refusal };
  }
  return undefined;
}

function classRefusal(
  program: ClassValueProgram,
  sources: readonly ts.SourceFile[],
  node: ts.ClassLikeDeclaration,
  reads: ClassBindingReads,
  exported: boolean,
): ClassRefusal | undefined {
  const name = className(node);
  const unsupported = (detail: string): ClassRefusal => ({
    code: "class-value-unsupported",
    detail: `class ${name} ${detail}`,
  });
  const definition = classDefinitionRefusal(node);
  if (definition) return definition;
  if (!program.functionObjects) return unsupported("is a value only where functions are objects (standalone)");
  const topLevel = ts.isSourceFile(node.parent);
  // Any text may name a top-level declaration. A nested one is in the scope of direct evals alone, whose own
  // admission refuses the class as a binding it cannot read.
  if (topLevel && sources.some((source) => program.dynamicTexts.has(source)))
    return unsupported("is in a program with dynamic code, whose text may read it (#7842)");
  // Only a sole Script or a module graph gives a declaration a home (`declarationsReadAsValues`).
  const startup = sources.filter((source) => !program.imports.deferred.has(source));
  const sharing = importingParts(startup, program.imports).find((part) => part.includes(node.getSourceFile()))!;
  if (topLevel && sharing.length > 1 && !sharing.every(ts.isExternalModule))
    return unsupported("is a Script's in a program of more than one source (#7842)");
  const member = node.members.map(memberRefusal).find(Boolean);
  if (member) return unsupported(`has ${member}, which the Prepared path does not define yet`);
  const heritage = heritageRefusal(program.checker, node);
  if (heritage) return unsupported(heritage);
  if (reads.written) return unsupported("has a binding the program writes (#7842)");
  // A read outside a declaration tests its binding: (#8825) the home of a top-level one has a TDZ slot
  // (`readBeforeDefinition`), (#8925) the entry of its block makes any other's (`entry-lexicals.ts`).
  const named =
    topLevel || !node.name
      ? []
      : symbolReads(program.checker, program.checker.getSymbolAtLocation(node.name), node, node.name);
  const early = named.find((read) => !readsAfterDefinition(read, node));
  if (early)
    return unsupported(`is read before its definition may have run (\`${early.parent.getText()}\`, its TDZ: #7842)`);
  return exported && exportLeavesProgram(node, program.carrierExports) && !exportsCarriers(node, program.carrierExports)
    ? {
        code: "class-export-unsupported",
        detail: `class ${name} is exported, and the program's exports present no class value`,
      }
    : undefined;
}

/**
 * The reads of a class's value: a declaration's binding's, or the binding a class expression initializes, or the
 * expression itself in any other position. Undefined: the class takes no part in the value path (an unread
 * top-level declaration without units, which evaluates nothing observable; (#8329) a nested one is a value).
 */
interface ClassBindingReads {
  readonly reads: readonly ts.Node[];
  readonly written: boolean;
}

function bindingReads(
  { checker, identity }: ClassValueProgram,
  node: ts.ClassLikeDeclaration,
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
  if (!name) return site ? { reads: [site], written: false } : unitsOnly(identity, node);
  const reads = symbolReads(checker, checker.getSymbolAtLocation(name), name.getSourceFile(), name);
  if (ts.isClassDeclaration(node) && reads.length === 0) return unitsOnly(identity, node);
  return { reads, written: preparedBindingRewritten(checker, name) };
}

/** A class nothing reads takes part where its units are lowered or (#8329) it is nested, whose definition makes a value. */
const unitsOnly = (
  identity: IrPlanningIdentityContext,
  node: ts.ClassLikeDeclaration,
): ClassBindingReads | undefined =>
  node.members.some(isClassMemberDeclaration) ||
  identity.classInitializersByDeclaration.has(node) ||
  classHeritage(node) ||
  !ts.isSourceFile(node.parent)
    ? { reads: [], written: false }
    : undefined;

/** A member the value path does not define yet; a TypeScript signature, index signature or erased field defines nothing. */
function memberRefusal(member: ts.ClassElement): string | undefined {
  if (ts.isSemicolonClassElement(member) || ts.isIndexSignatureDeclaration(member)) return undefined;
  if (ts.isPropertyDeclaration(member)) return isErasedField(member) ? undefined : fieldRefusal(member);
  if (ts.isClassStaticBlockDeclaration(member))
    return anyNode(member.body, declaresResources)
      ? "a `using` declaration in a static block"
      : initializerRefusal(member.body, "a static block");
  if (!ts.isMethodDeclaration(member) && !ts.isAccessor(member) && !ts.isConstructorDeclaration(member))
    return `a ${ts.SyntaxKind[member.kind]}`;
  if (!member.body) return undefined;
  if (ts.isConstructorDeclaration(member)) {
    // `static constructor() {}` is a static method whose key is "constructor", which has no name node to define by.
    if (isStaticElement(member)) return "a static method named `constructor`";
    const isParameterProperty = (parameter: ts.ParameterDeclaration) =>
      ts.getCombinedModifierFlags(parameter) & ts.ModifierFlags.ParameterPropertyModifier;
    if (member.parameters.some(isParameterProperty)) return "a parameter property";
  } else {
    const key = keyRefusal(member.name);
    if (key) return key;
  }
  return bodyRefusal(member);
}

/** What an element's computed key has no lowering for. */
function keyRefusal(name: ts.PropertyName): string | undefined {
  const key = evaluatedKey(name);
  if (!key) return undefined;
  // (#8159) The inventory owns a function made inside a key's expression by the class, which is no unit to lift it in.
  if (holds(name, ts.isFunctionLike) && !directFunctionKey(key)) return "a computed key that makes a function";
  // (#8385) The class's record, which a private name is read from, is no binding of the code that evaluates a key.
  return refersToPrivateName(name) ? "a private name in a computed key" : undefined;
}

/**
 * (#8336) A field the value path does not define (`class-initializers.ts`): an auto-accessor (its own step), a key
 * {@link keyRefusal} refuses, or what {@link initializerRefusal} names.
 */
function fieldRefusal(field: ts.PropertyDeclaration): string | undefined {
  if (ts.getCombinedModifierFlags(field) & ts.ModifierFlags.Accessor) return "an auto-accessor";
  return keyRefusal(field.name) ?? (field.initializer && initializerRefusal(field.initializer, "a field initializer"));
}

/** A `using` declaration, which no lowering of a static block disposes yet. */
const declaresResources = (node: ts.Node): boolean =>
  ts.isVariableDeclarationList(node) && isResourceDeclarationList(node);

/** A direct `eval` that may run its text. (#8949) One whose text PerformEval rejects throws the SyntaxError anywhere. */
const runsEvalText = (node: ts.Node): boolean => isDirectEvalCall(node) && !rejectsLiteralEvalText(node);

/** What the code of an initializer (`where`) has no lowering for: a `super` property (the home object), {@link runsEvalText}. */
function initializerRefusal(code: ts.Node, where: string): string | undefined {
  if (anyNode(code, (node) => node.kind === ts.SyntaxKind.SuperKeyword)) return `a \`super\` reference in ${where}`;
  return anyNode(code, runsEvalText) ? `a direct \`eval\` call in ${where}` : undefined;
}

/**
 * (#7844) What a member unit's body lowering (`lowerFunctionAstToIr`) refuses, refused here first so the unit is never
 * claimed: (#7961) a parameter its entry does not bind (`entryBindingRefusal`), a `super` reference (its
 * [[HomeObject]] comes with the extends work, #7488), an `arguments` use outside a constructor's, an accessor's,
 * an ordinary method's or a sync generator method's entry frame (`arguments-object.ts`), and a direct `eval` that may
 * run its text ({@link runsEvalText}).
 */
function bodyRefusal(member: ClassMemberDeclaration): string | undefined {
  const parameter = entryBindingRefusal(member.parameters, member.body!);
  if (parameter) return parameter;
  const derived = derivedConstructorRefusal(member);
  if (derived) return derived;
  if (
    ownArgumentsObjectUse(member) !== "none" &&
    !readsOwnArgumentsEntry(member) &&
    !materializesStableArguments(member, true)
  )
    return "an `arguments` use";
  return holds(member, runsEvalText) ? "a direct `eval` call" : undefined;
}

/** Whether the member's code, nested functions and arrows included (a nested class's not), holds a node `test` accepts. */
function holds(member: ts.Node, test: (node: ts.Node) => boolean): boolean {
  const visit = (child: ts.Node): boolean =>
    test(child) || (!ts.isClassLike(child) && (ts.forEachChild(child, visit) ?? false));
  return ts.forEachChild(member, visit) ?? false;
}

/**
 * (#8167) The `super` and `this` uses a member's lowering takes: a derived constructor's own `super(…)` call and its
 * own `this`, read through its record (`derived-constructors.ts`). A `super` property (the home object), a `super` or
 * `this` inside a nested function or arrow of a derived constructor (its record is no capture), and any other `super`
 * are refused.
 */
function derivedConstructorRefusal(member: ClassMemberDeclaration): string | undefined {
  const derived = isDerivedConstructor(member);
  const ownCall = (node: ts.Node) => ts.isCallExpression(node.parent) && node.parent.expression === node;
  const nested = (node: ts.Node) => ts.findAncestor(node.parent, ts.isFunctionLike) !== member;
  if (holds(member, (node) => node.kind === ts.SyntaxKind.SuperKeyword && (!derived || !ownCall(node) || nested(node))))
    return "a `super` reference other than a derived constructor's own `super(…)` call (#8167)";
  if (derived && holds(member, (node) => node.kind === ts.SyntaxKind.ThisKeyword && nested(node)))
    return "a closure over a derived constructor's `this` (#8167)";
  return undefined;
}

/**
 * (#8167) A heritage the class value does not take: one that makes a function (the inventory owns it by the class),
 * and (#8441) a realm global whose object `super(…)` does not make. `undefined` and any other non-constructor is
 * ClassDefinitionEvaluation's TypeError at run time.
 */
function heritageRefusal(checker: ts.TypeChecker, node: ts.ClassLikeDeclaration): string | undefined {
  const heritage = classHeritage(node);
  if (!heritage) return undefined;
  if (anyNode(heritage, (child) => ts.isFunctionLike(child) || ts.isClassLike(child)))
    return "has a heritage that makes a function, which no unit lifts (#8167)";
  if (heritage.kind === ts.SyntaxKind.NullKeyword) return undefined;
  const ctor = ts.isIdentifier(heritage) ? realmConstructorId(heritage.text) : undefined;
  if (ts.isIdentifier(heritage) && !(ctor && isHeritageConstructor(ctor))) {
    const declarations = checker.getSymbolAtLocation(heritage)?.declarations ?? [];
    if (declarations.length > 0 && declarations.every((declaration) => declaration.getSourceFile().isDeclarationFile))
      return `extends the realm global \`${heritage.text}\`, whose instances the Prepared path does not make (#8167)`;
  }
  return undefined;
}

/** Whether `root` or any node under it, nested functions and classes included, is one `test` accepts. */
function anyNode(root: ts.Node, test: (node: ts.Node) => boolean): boolean {
  const visit = (child: ts.Node): boolean => test(child) || (ts.forEachChild(child, visit) ?? false);
  return visit(root);
}
