// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { PROPERTY_DESCRIPTOR_FIELDS } from "../../shared/contracts/descriptor-word.js";
import { sourceDirectEvalCallees } from "../../shared/intrinsic-prototype-writes.js";
import { annexBWritesScriptBinding } from "../../shared/annexb-block-functions.js";
import { blockVarProperties } from "../functions/annexb-block-function-values.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { isDeclaredGlobally } from "../../shared/script-global-names.js";
import {
  directlyWrittenIdentifier,
  identifierValueSymbol,
  isAssignmentOperator,
  isExpandoSymbol,
  isNonReferenceName,
  isStoreTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { isStrictModule } from "../../shared/is-strict-function.js";
import { isProvidedGlobalName } from "../../shared/contracts/provided-global-name.js";
import {
  isInWithBody,
  isModuleInitVarList,
  isTopLevelStatementDeclaration,
  type RepeatedGlobals,
} from "../../shared/var-declaration-lists.js";
import { isAssignedByPatternOrForOfHead, isForInHeadName } from "../bindings/destructuring-pattern-shape.js";
import { ts } from "../../ts-api.js";
import { isUpdate } from "../analysis/operand-admissibility.js";
import { evalMayDeclareAround, readsGlobalThisObject } from "./builtin-global-binding.js";
import { globalObjectEscapesAt, globalFunctionThisBinder, KEYED_OBJECT_STATICS } from "./global-object-escape.js";
import { mayReadDescriptorOperand, type RealmGlobals } from "./realm-static-call.js";
import { literalFieldName } from "../objects/literal-field-name.js";
import { functionsAloneInBinding } from "../modules/script-function-bindings.js";
import { moduleInitBindings } from "../modules/module-init-vars.js";
import {
  BUILTIN_RUNG_NAMES,
  inheritedGlobalKey,
  realmOwnsGlobal,
  realmGlobalMayHold,
} from "../program/builtin-prototype-keys.js";
import { liveGlobalFunctionNames } from "./global-function-values.js";
import { moduleDeclares } from "../modules/module-declares.js";
import { memberWrites } from "./realm-member-writes.js";
import { isRealmCode } from "./realm-code.js";

const NO_SITES: ReadonlySet<ts.Node> = new Set();
const NO_NAMES: ReadonlySet<string> = new Set();

/** Whether nothing binds a name of `symbol`, (#9735) which the checker gives `x` in `x = {}; x.k = 1` too. */
const isUnboundInSource = (symbol: ts.Symbol | undefined): boolean =>
  symbol === undefined ||
  (isExpandoSymbol(symbol) && !symbol.declarations!.some((each) => each.getSourceFile().isDeclarationFile));

export interface ScriptVarPropertyInput {
  readonly checker: ts.TypeChecker;
  /** The Script, or (#9033) the program's modules. */
  readonly startup: readonly ts.SourceFile[];
  /** Those and the dynamic sources that share its bindings. */
  readonly sources: readonly ts.SourceFile[];
  readonly isScriptThis: (node: ts.Expression) => boolean;
  readonly globals: RealmGlobals;
  /**
   * The program is the Script and the functions `Function` makes of its literal texts, no eval's text. So `sources`
   * holds every write of a global name, (#9143) and one in such a function creates a property as the Script's do.
   */
  readonly scriptReceiverWrites: boolean;
  readonly scriptGoal: boolean;
  readonly evalGlobalNames: ReadonlySet<string>;
  /** (#8373) The names the realm's libraries define on the global object. */
  readonly libraryNames: readonly string[];
  /** (#8897) The function declarations whose binding is their property too (`script-function-properties.ts`). */
  readonly functions: ReadonlySet<ts.FunctionDeclaration>;
  /** (#8813) Some call reaches the sloppy function without a receiver: its `this` is the global object there. */
  readonly receivesGlobalObject: (fn: ts.Node) => boolean;
  /** (#9045) Every call passes an object that the program makes. */
  readonly receivesObject: (fn: ts.Node) => boolean;
  /** (#8635) The program is a library or on one: another Script reads and writes the same global object. */
  readonly sharesGlobalObject: boolean;
}

/** Connect names to their property on the global object: a Script's var declarations, and what a write creates. */
export function scriptVarProperties({
  checker,
  startup,
  sources,
  isScriptThis,
  globals,
  scriptReceiverWrites,
  scriptGoal,
  evalGlobalNames,
  libraryNames,
  functions,
  receivesGlobalObject,
  receivesObject,
  sharesGlobalObject,
}: ScriptVarPropertyInput) {
  // Eval and Annex B declarations are asked of it alone: a module's bind nothing on the global object.
  const script = startup[0]!;
  // The `var`s and (#8897) `functions` whose binding is their property.
  const declarations = new Set<ts.Node & { readonly name?: ts.Node }>();
  const names = new Set<string>();
  // (#8373) The `var`s of a realm library's global: they bind nothing, and a write of one stores into the property.
  const libraryVars = new Set<ts.Node>();
  // The conversion methods OrdinaryToPrimitive reads from the global object when a call coerces it.
  const conversions = new Set<string>();
  const implicit = new Set<string>();
  const withReceiverSymbols = new Map<string, ts.Symbol>();
  // What the checker binds a reference to a created property to: a "declaration" that created none of its own.
  const createdSymbols = new Set<ts.Symbol>();
  const receiverProperties = new Map<string, boolean>();
  // (#9787) The names an assignment, an update, a pattern or a loop head writes.
  const written = new Set<string>();
  let blockVars: ReturnType<typeof blockVarProperties> | undefined;
  let readsUnstoredKey = false;
  if (!script.isDeclarationFile) {
    // (#8042) A global eval's var of the same name is the script var's property: it reads and writes its storage.
    const observed = new Set<string>(evalGlobalNames);
    // The keys the source spells next to the global object.
    const spelled = new Set<string>();
    // (#8414) Those of them whose presence it tests (`"x" in this`, `Object.hasOwn(this, "x")`).
    const tested = new Set<string>();
    const receiverWrites = new Map<string, Set<ts.Node>>();
    const otherMemberUses = new Set<string>();
    const writtenMembers = new Set<string>();
    // (#9033) The keys a write through `globalThis` creates: a name nothing binds reads such a property.
    const created = new Set<string>();
    let dynamicScope = false;
    // Every var is a property: (#8897) a name in the body of `with (globalThis)` reads the object, and (#9787)
    // `Object.freeze(this)` ends the writes of each.
    let bindsEveryVar = false;
    let globalDescriptor = false;
    let globalEscapes = sharesGlobalObject;
    const spell = (key: string) => {
      observed.add(key);
      spelled.add(key);
    };
    const keyOf = (expression: ts.Expression | undefined, testsPresence: boolean) => {
      const key = expression && skipOuterExpressions(expression);
      if (key && ts.isStringLiteralLike(key)) {
        spell(key.text);
        if (testsPresence) tested.add(key.text);
      }
    };
    const isGlobalObject = (node: ts.Expression) =>
      isScriptThis(node) || readsGlobalThisObject(node, globals.isPristineGlobal);
    // In strict code a call without a receiver binds no global object. A Script may have an `export`.
    const sloppyThisBinder = (node: ts.Node) => {
      const isStrict = !scriptGoal && isStrictModule(node.getSourceFile());
      const fn = isStrict ? undefined : globalFunctionThisBinder(node);
      return fn && !receivesObject(fn) ? fn : undefined;
    };
    const mayBeGlobalObject = (node: ts.Expression) => {
      if (isGlobalObject(node)) return true;
      const fn = sloppyThisBinder(node);
      return fn !== undefined && receivesGlobalObject(fn);
    };
    const visit = (node: ts.Node): void => {
      const globalObject = ts.isExpression(node) && isGlobalObject(node);
      const name = writtenName(node);
      if (
        !globalEscapes &&
        (globalObject || sloppyThisBinder(node) !== undefined) &&
        globalObjectEscapesAt(node as ts.Expression, globals.isPristineGlobal)
      )
        globalEscapes = true;
      if (scriptReceiverWrites && !globalDescriptor && globalObject && mayReadDescriptorOperand(node, globals)) {
        globalDescriptor = true;
        for (const key of PROPERTY_DESCRIPTOR_FIELDS) observed.add(key);
      }
      dynamicScope ||= ts.isWithStatement(node);
      bindsEveryVar ||=
        (ts.isWithStatement(node) && isGlobalObject(skipOuterExpressions(node.expression))) ||
        (ts.isCallExpression(node) &&
          setsIntegrity(node) &&
          mayBeGlobalObject(skipOuterExpressions(node.arguments[0]!)));
      if (name) written.add(name.text);
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const receiver = skipOuterExpressions(node.expression);
        const key = literalFieldName(node);
        if (key !== undefined) {
          if (mayBeGlobalObject(receiver)) spell(key);
          if (isStoreTarget(node)) writtenMembers.add(key);
          const site = scriptReceiverWrites ? thisAssignment(node) : undefined;
          if (site) {
            receiverWrites.set(key, (receiverWrites.get(key) ?? new Set()).add(site));
          } else otherMemberUses.add(key);
        }
      } else if (name) {
        if (holdsLiveFunction(name)) {
          implicit.add(name.text);
          createdSymbols.add(identifierValueSymbol(checker, name)!);
        } else if (
          // (#9218) A name that a text given to another realm updates may be a property the Script creates there.
          (!updatesName(node) || ts.findAncestor(node, isRealmCode) !== undefined) &&
          !isOwnRealmKey(name.text) &&
          (startup.includes(name.getSourceFile()) || scriptReceiverWrites) &&
          // A block function's var binding exists before the write, though the checker has no symbol for it here.
          !annexBWritesScriptBinding(script, name.text) &&
          isUnboundInSource(identifierValueSymbol(checker, name))
        )
          implicit.add(name.text);
      } else if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.InKeyword &&
        mayBeGlobalObject(skipOuterExpressions(node.right))
      ) {
        keyOf(node.left, true);
      } else if (
        (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
        node.arguments?.length &&
        isGlobalObject(skipOuterExpressions(node.arguments[0]!)) &&
        coercesArgument(skipOuterExpressions(node.expression), globals)
      ) {
        // OrdinaryToPrimitive reads both methods from the live receiver.
        for (const name of BUILTIN_RUNG_NAMES.conversions) {
          observed.add(name);
          conversions.add(name);
        }
      } else if (
        ts.isCallExpression(node) &&
        node.arguments.length >= 2 &&
        mayBeGlobalObject(skipOuterExpressions(node.arguments[0]!))
      ) {
        const callee = skipOuterExpressions(node.expression);
        if (ts.isPropertyAccessExpression(callee) && KEYED_OBJECT_STATICS.has(callee.name.text))
          keyOf(node.arguments[1], callee.name.text === "hasOwn");
      }
      for (const key of globalThisWrites(node, globals)) created.add(key);
      ts.forEachChild(node, visit);
    };
    const holdsLiveFunction = liveGlobalFunctionNames(checker, sources);
    // A sloppy assignment to an unbound name creates a property even if the script never spells `this`.
    for (const source of startup) visit(source);
    // (#8135) A write in a `with` body creates the same property when no record has the name. A direct eval in the
    // Script may declare the name; one in a function only there, where a read is refused (`resolvesImplicit`).
    const scriptEval = sourceDirectEvalCallees(script).some((callee) => runsAtTopOf(script, callee));
    if (scriptEval) implicit.clear();
    for (const source of sources)
      if (!startup.includes(source) && (scriptReceiverWrites || mayUseGlobalObject(source.text))) visit(source);
    // (#8373) A realm library creates its properties before the Script runs; a `var` of the name finds them there.
    for (const name of libraryNames) implicit.add(name);
    const unavailable = new Set<string>();
    // A Module's declarations are no properties.
    for (const statement of scriptGoal ? script.statements : []) {
      for (const entry of moduleInitBindings(statement, "with-for-in-of-heads")) {
        if (!("name" in entry)) continue;
        const { name, declaration } = entry;
        if (!isDeclaredGlobally(script, name.text)) continue;
        const symbol = identifierValueSymbol(checker, name);
        if (
          libraryNames.includes(name.text) &&
          symbol &&
          isModuleInitVarList(declaration.parent, "with-for-in-of-heads")
        ) {
          libraryVars.add(declaration);
          createdSymbols.add(symbol);
          continue;
        }
        const isRead =
          bindsEveryVar ||
          observed.has(name.text) ||
          (globalEscapes && writtenMembers.has(name.text) && !ts.isForStatement(declaration.parent.parent));
        if (!isRead && !globalEscapes) continue;
        // Where the object only escapes, a `var` of a block or loop stays a binding, since a loop counter as a
        // property is slow, but (#9795) one in no `for` head that a write to a member may mean. Reading its key aborts.
        if (
          (!isRead && !isTopLevelStatementDeclaration(declaration)) ||
          !canBeProperty(script, name.text, declaration) ||
          !symbol?.declarations?.includes(declaration)
        ) {
          unavailable.add(name.text);
          continue;
        }
        declarations.add(declaration);
        names.add(name.text);
      }
    }
    for (const name of unavailable) names.delete(name);
    blockVars = blockVarProperties(
      checker,
      script,
      (name) => scriptGoal && (globalEscapes || observed.has(name)) && !isRealmGlobalKey(name),
    );
    for (const name of blockVars.names) names.add(name);
    for (const declaration of declarations)
      if (!names.has((declaration.name as ts.Identifier).text)) declarations.delete(declaration);
    for (const declaration of functions) {
      declarations.add(declaration);
      names.add(declaration.name!.text);
    }
    // ToPropertyDescriptor consults the live object, including fields absent until a write creates them.
    // These are property keys only. A direct eval of the Script still prevents claiming bare identifiers.
    if (globalDescriptor && !dynamicScope)
      for (const key of PROPERTY_DESCRIPTOR_FIELDS)
        if (!names.has(key) && !unavailable.has(key) && !declaresFunction(script, key))
          receiverProperties.set(key, true);
    // An ordinary write on a function receiver can reach the same global object a Script reads.
    // Grant the key while absent; the runtime checks the actual receiver on every access.
    for (const [key, sites] of receiverWrites) {
      const observedOnGlobal = observed.has(key);
      if (
        (!observedOnGlobal && (dynamicScope || !otherMemberUses.has(key))) ||
        isOwnRealmKey(key) ||
        unavailable.has(key) ||
        names.has(key) ||
        annexBWritesScriptBinding(script, key)
      )
        continue;
      // TypeScript can bind a top-level property assignment as if the assignment declared a variable.
      const symbol = checker.resolveName(key, script, ts.SymbolFlags.Value, false);
      if (symbol && (!symbol.declarations?.length || !symbol.declarations.every((d) => sites.has(d)))) continue;
      if (dynamicScope && (scriptEval || !symbol)) continue;
      receiverProperties.set(key, observedOnGlobal);
      if (!observedOnGlobal || scriptEval) continue;
      if (dynamicScope && symbol) withReceiverSymbols.set(key, symbol);
      else {
        implicit.add(key);
        if (symbol) createdSymbols.add(symbol);
      }
    }
    // (#8143) An escaped global object, a key a write creates and a spelled key nothing creates: its storage may lack
    // the key read. (#8414) A presence test of a function declaration's or a realm global's name reads one too.
    const declaredKeys = new Set(scriptGoal ? scriptGlobalDeclarations(script).names : []);
    if (!scriptEval) for (const key of created) if (!declaredKeys.has(key)) implicit.add(key);
    readsUnstoredKey =
      globalEscapes ||
      implicit.size > 0 ||
      [...receiverProperties.values()].includes(true) ||
      [...spelled].some((key) => (tested.has(key) ? !names.has(key) : !declaredKeys.has(key) && !realmOwnsGlobal(key)));
  }
  const resolvesImplicit = (node: ts.Identifier) => {
    if (implicit.has(node.text)) {
      if (isNonReferenceName(node) || evalMayDeclareAround(node, NO_SITES)) return false;
      const symbol = identifierValueSymbol(checker, node);
      return symbol === undefined || createdSymbols.has(symbol) || isExpandoSymbol(symbol);
    }
    const expected = withReceiverSymbols.get(node.text);
    if (!expected || node.getSourceFile() !== script || isNonReferenceName(node)) return false;
    // The global lookup is valid outside object environments, which a function made in a `with` body keeps. Block, catch
    // and function scopes may still shadow the property; require the exact write symbol.
    if (isInWithBody(node, true)) return false;
    return (
      (identifierValueSymbol(checker, node) ?? checker.resolveName(node.text, node, ts.SymbolFlags.Value, false)) ===
      expected
    );
  };
  return {
    source: script,
    names,
    /** (#9787) The Script's functions whose bindings no code writes, so the compiler knows the value of each. */
    fixedFunctions: scriptReceiverWrites ? functionsNeverWritten(script, written) : NO_NAMES,
    libraryVars,
    owns: (declaration: ts.Node) =>
      libraryVars.has(declaration) || declarations.has(declaration) || blockVars?.owns(declaration) === true,
    resolves: (node: ts.Identifier) => {
      if (resolvesImplicit(node)) return true;
      // The declared name itself: a `with` body's initializer writes it as a reference.
      if (ts.isVariableDeclaration(node.parent) && node.parent.name === node) return declarations.has(node.parent);
      if (!names.has(node.text) || isNonReferenceName(node)) return false;
      if (blockVars?.resolves(node)) return true;
      const resolved = identifierValueSymbol(checker, node)?.declarations;
      if (!resolved?.length) return false;
      // The checker can prefer a declaration-file global over a real Script var.
      // An intervening source binding still keeps its own scope.
      return (
        resolved.some((declaration) => declarations.has(declaration)) ||
        (conversions.has(node.text) && resolved.every((declaration) => declaration.getSourceFile().isDeclarationFile))
      );
    },
    /** The property exists only once a sloppy write created it: a read before that is a ReferenceError. */
    mayBeAbsent: resolvesImplicit,
    /**
     * Whether code may read a key of the global object that its storage lacks. A property read through an alias can
     * reach a sloppy function's global receiver after it escapes (`receiverMayEscape`).
     */
    readsUnstoredKey: (receiverMayEscape: boolean): boolean =>
      readsUnstoredKey || (receiverMayEscape && receiverProperties.size > 0),
  };
}

/** Whether the Script declares a function `name`, at its top or in a block that writes its `var`. */
const declaresFunction = (script: ts.SourceFile, name: string): boolean =>
  moduleDeclares(script, name, true) || annexBWritesScriptBinding(script, name);

/**
 * Whether the `var` `name` of the Script can be its property: no name of the realm's, a function's or a block
 * function's, and no pattern leaf or for-in or for-of head, whose stores write a binding.
 */
const canBeProperty = (
  script: ts.SourceFile,
  name: string,
  declaration: ts.VariableDeclaration | ts.BindingElement,
): declaration is ts.VariableDeclaration =>
  !realmGlobalMayOwn(name) &&
  ts.isVariableDeclaration(declaration) &&
  !declaration.type &&
  isModuleInitVarList(declaration.parent, "with-for-in-of-heads") &&
  !ts.isForInStatement(declaration.parent.parent) &&
  !ts.isForOfStatement(declaration.parent.parent) &&
  !declaresFunction(script, name);

/** Whether `node` runs in the activation of `script` itself, in no function or class of it. */
const runsAtTopOf = (script: ts.SourceFile, node: ts.Node): boolean =>
  node.getSourceFile() === script &&
  !ts.findAncestor(node.parent, (parent) => ts.isFunctionLike(parent) || ts.isClassLike(parent));

/**
 * Whether the global object may have `name` before any code runs as a property of its own. A `var` of a key it only
 * inherits (`toString`) makes one.
 */
const realmGlobalMayOwn = (name: string): boolean =>
  name === "globalThis" || (realmGlobalMayHold(name) && !inheritedGlobalKey(name));

/** Whether the realm itself holds the global object's key `name`, or no source can name it. */
const isRealmGlobalKey = (name: string): boolean => realmGlobalMayHold(name) || !name.length;

/** (#9254) A realm key that is no inherited name: the first store to one of those (`toString = f`) creates a property. */
const isOwnRealmKey = (name: string): boolean => isRealmGlobalKey(name) && !inheritedGlobalKey(name);

/** A key that code in a function may not name as a global: the realm's, or `arguments`, which the function binds. */
export const excludedGlobalKey = (name: string): boolean => name === "arguments" || isRealmGlobalKey(name);
/** `x += v`, `x &&= v`, `x++` or `--x`, whose read finds the property or throws: it creates none. */
const updatesName = (node: ts.Node): boolean =>
  isUpdate(node) || (ts.isBinaryExpression(node) && node.operatorToken.kind !== ts.SyntaxKind.EqualsToken);

/** The name an assignment or an update stores into, or (#8403) a `for (p in o)` or a pattern does. */
function writtenName(node: ts.Node): ts.Identifier | undefined {
  if (ts.isIdentifier(node)) return isForInHeadName(node) || isAssignedByPatternOrForOfHead(node) ? node : undefined;
  if (!isUpdate(node) && !(ts.isBinaryExpression(node) && isAssignmentOperator(node.operatorToken.kind)))
    return undefined;
  const target = skipOuterExpressions(isUpdate(node) ? node.operand : node.left);
  return ts.isIdentifier(target) ? target : undefined;
}

/** The names of the Script's functions whose binding no code writes, where the program writes the names `written`. */
const functionsNeverWritten = (script: ts.SourceFile, written: ReadonlySet<string>): ReadonlySet<string> =>
  new Set(
    [...functionsAloneInBinding(script).keys()].filter(
      (name) => !written.has(name) && !annexBWritesScriptBinding(script, name),
    ),
  );

/** The assignment `this.key = value` that writes the member `node`. */
function thisAssignment(node: ts.PropertyAccessExpression | ts.ElementAccessExpression): ts.Expression | undefined {
  const target = outermostParenthesized(node);
  const site = target.parent;
  return skipOuterExpressions(node.expression).kind === ts.SyntaxKind.ThisKeyword &&
    ts.isBinaryExpression(site) &&
    site.left === target &&
    site.operatorToken.kind === ts.SyntaxKind.EqualsToken
    ? site
    : undefined;
}

/** Whether a call may be `Object.freeze(x)` or `Object.seal(x)`: by the name of the method, whatever object has it. */
const setsIntegrity = ({ expression, arguments: { length } }: ts.CallExpression): boolean =>
  length > 0 &&
  ts.isPropertyAccessExpression(expression) &&
  (expression.name.text === "freeze" || expression.name.text === "seal");

/** Whether `text` may spell the global object: `this`, `globalThis` or an escape. */
const mayUseGlobalObject = (text: string): boolean => /this|globalThis|\\/.test(text);

/** The keys `node` creates on `globalThis`: `globalThis.k = v`, `Object.defineProperty(globalThis, "k", d)`. */
function globalThisWrites(node: ts.Node, { isPristineGlobal }: RealmGlobals): readonly string[] {
  const keys: string[] = [];
  memberWrites(node, (write) => {
    if (!("key" in write) || write.key === undefined || !write.receiver) return;
    if (write.key === "arguments" || isOwnRealmKey(write.key)) return;
    if (readsGlobalThisObject(skipOuterExpressions(write.receiver), isPristineGlobal)) keys.push(write.key);
  });
  return keys;
}

function coercesArgument(callee: ts.Expression, globals: RealmGlobals): boolean {
  return (
    ts.isIdentifier(callee) &&
    (callee.text === "String" || callee.text === "Number") &&
    globals.isPristineGlobal(callee)
  );
}
