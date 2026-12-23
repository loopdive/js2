// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 V) The IR's own home for a top-level `var`, for a pipeline with no
 * legacy slot to share (the Prepared whole-program path). (#7685) An ES
 * module's `var` gets the same home: it is a binding of the module environment
 * record, hoisted and `undefined` before its initializer like a script's (only
 * a script's also makes a global-object property). Codegen's `scriptVarHome`
 * names the carrier of the `__mod_<name>` slot legacy allocated; here the IR
 * allocates the global itself, so the home follows from the checker type and
 * the binding's uses alone, in the same `IrScriptVarHome` vocabulary the
 * resolver already reads.
 *
 * The `typed` home is a `number` or `boolean` binding whose reads all follow
 * its initializer (`scriptVarReadsFollowInitializer`), since an `f64` or `i32`
 * global cannot hold the hoisted `undefined`, and whose stored values are all
 * typed. (#7354 H) Where the lane has the dynamic carrier, every other
 * top-level `var` gets the `dynamic` home: the carrier holds `undefined`
 * before the initializer runs, so it needs no reads proof, and a value the
 * carrier cannot hold yet is refused at its store, not here. A string home
 * needs the presentation's string policies (#7354 Str).
 *
 * (#7831) A top-level `let`/`const` holding a value the resolver does not type (`holdsUntypedValue`) has the same
 * `dynamic` home on that lane. (#8413) That includes a Map, whose native struct only the ordinary pipeline stores. The
 * resolver asks for this home where it has no typed value kind; the binding's TDZ global, not a reads proof, guards a
 * read before its initializer.
 *
 * Not shared with codegen's classifier: that one reads back the slot legacy's
 * allocation chose (including legacy's own zero for an unwritten typed slot),
 * so a common core would either change legacy's answer or inherit its zero.
 */
import type { BindingLeaf } from "../bindings/binding-pattern-plan.js";
import { moduleBindingLexicalFlags } from "./module-init-vars.js";
import { sharesFunctionBinding } from "./script-function-bindings.js";
import { GLOBAL_CONSTANTS } from "../../shared/ambient-intrinsics.js";
import { withBodyReferenceSymbol } from "../../shared/var-declaration-lists.js";
import { primitiveRealmMethodCall } from "../functions/function-object-lowering.js";
import { isJsPropertyDeclarationTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { type NamedVariableDeclaration, scriptVarReadsFollowInitializer } from "./module-binding-script-var.js";
import {
  type IrModuleBindingDeclaration,
  type IrScriptVarHome,
  moduleBindingDeclarations,
  sourceModuleExportsSymbol,
} from "./module-bindings.js";
import { suspendsAtAwait } from "../async/generator-selection.js";
import { IrUnsupportedError } from "../outcomes.js";
import { moduleDeclares } from "./module-declares.js";
import type { ModuleExports } from "./module-export-resolution.js";

/**
 * The `scriptVarHome` and (#7831) `lexicalHome` resolver options of a pipeline whose IR owns every top-level binding's
 * storage, over the program's `startupSources`: every source but its literal dynamic-code sources (#7363 A3, #7487).
 * Every script of a program shares one global scope, and the reads proof walks only the declaration's file, so a typed
 * home needs that file to be the program's only startup source: a read in another script or module that runs first
 * would otherwise go unseen. The dynamic home needs it too: each script's module-init stores the hoisted `undefined`
 * into its own globals, so a script that runs first would read the carrier's null. (#7715, #7685, #8569) The bindings
 * of a module that `initializesBeforeItsReaders` meet both rules (`ownsStartup`). A called eval source declares
 * nothing; a `Function` source declares only its function, under a synthesized name no other code spells. Neither
 * stores into an identifier (a text that does is no site, `literal-dynamic-code.ts`: the write walks see only the
 * declaring file), so neither stores a hoisted `undefined`, owns a binding asked about here or writes one. An eval
 * source runs only from its site, after the startup source's prologue; a function source's body only when the value its
 * site makes is called. Their reads break no proof: the site names `eval` or `Function`, so its file has no typed home
 * (`sourceRunsDynamicCode`).
 * `storesDynamic` (the lane's dynamic provenance, absent without a carrier) says whether a store may be the
 * dynamic value.
 */
export function irOwnedScriptVarHome(
  checker: ts.TypeChecker,
  startupSources: readonly ts.SourceFile[],
  { initializesBeforeItsReaders, importsItself }: Pick<ModuleExports, "initializesBeforeItsReaders" | "importsItself">,
  storesDynamic?: (declaration: ts.VariableDeclaration) => boolean,
  entrySource?: ts.SourceFile,
): (declaration: IrModuleBindingDeclaration) => IrScriptVarHome | undefined {
  const soleSource = startupSources.length === 1 ? startupSources[0] : undefined;
  const presentsExports =
    storesDynamic !== undefined && entrySource !== undefined && entryExportsOnlyLocalBindings(checker, entrySource);
  // (#7715, #8569) Such a module's initializer runs before any importer can call back into it. Importers read the same
  // source-owned slot, and the entry presents its own exports. A public forwarding boundary still uses the existing ABI.
  const ownsStartup = (declaration: NamedVariableDeclaration | BindingLeaf): boolean => {
    const source = declaration.getSourceFile();
    const binding = checker.getSymbolAtLocation(declaration.name);
    return (
      source === soleSource ||
      (initializesBeforeItsReaders(source) &&
        binding !== undefined &&
        (presentsExports || !sourceModuleExportsSymbol(source, binding, checker)))
    );
  };
  return (declaration) => {
    if (!isNamedBinding(declaration)) return undefined;
    const leaf = ts.isBindingElement(declaration);
    // (#7831) A `let`/`const` stores no hoisted `undefined` and has one declarator: only the startup and value rules.
    // (#7953) A pattern leaf holds what a [[Get]] answered, whatever the checker types it.
    if (moduleBindingLexicalFlags(declaration) !== 0)
      return storesDynamic &&
        ownsStartup(declaration) &&
        (leaf || (declaration.type === undefined && holdsUntypedValue(checker, declaration)))
        ? "dynamic"
        : undefined;
    // (#8232, #8300) A Script `var` of a function's name stores into the function's home.
    if (storesDynamic && sharesFunctionBinding(declaration)) return undefined;
    // (#7354 Fa, N1) Any other var sharing its name with a function declaration (a pattern, a loop head, a nested
    // `var`) would need its own store into the function's home: it has no sound home.
    if (moduleDeclares(declaration.getSourceFile(), declaration.name.text, true))
      throw new IrUnsupportedError(
        "type-resolution-unsupported",
        "build",
        `script var ${declaration.name.text} shares its binding with a function declaration`,
      );
    // A script `var` of a non-writable global value property never stores; a module's of that name keeps the
    // resolver's scalar rule.
    if (!ownsStartup(declaration) || GLOBAL_CONSTANTS.has(declaration.name.text)) return undefined;
    // (#7372 1b) A repeated `var` is one binding: the home is its first declarator's (the resolver's canonical one),
    // each later one a write. A JS property declaration on the binding (`o.p = v`, `Object.defineProperty(o, …)`)
    // declares no binding; the call itself is refused by name where from-ast meets it (#7364).
    const declarators = moduleBindingDeclarations(declaration.name, checker, "with-for-in-of-heads");
    const symbol = withBodyReferenceSymbol(declaration.name, checker) ?? checker.getSymbolAtLocation(declaration.name);
    const declarations = symbol?.declarations ?? [];
    const own = (other: ts.Declaration) =>
      !other.getSourceFile().isDeclarationFile && !isJsPropertyDeclarationTarget(other);
    if (declarators[0] !== declaration || declarations.filter(own).length !== declarators.length) return undefined;
    if (leaf) return storesDynamic ? "dynamic" : undefined;
    const type = checker.getTypeAtLocation(declaration.name);
    // A TypeScript annotation other than `any` is the binding's contract: the binding gets the typed home or none,
    // never the dynamic one. A store of a value the checker types `any` into it is then refused by the resolver's
    // retype rule ("unsupported"), which names the binding.
    const annotated = declaration.type !== undefined && type !== checker.getAnyType();
    // (#8569) A module that imports itself reads its bindings under other spellings, which the reads proof misses.
    if (
      (type.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)) !== 0 &&
      scriptVarReadsFollowInitializer(checker, declaration) &&
      !(storesDynamic && importsItself(declaration.getSourceFile())) &&
      (annotated || !storesDynamic?.(declaration))
    )
      return "typed";
    // (#7372) A `var` nested in top-level code has the same global; its reads never follow a proven initializer.
    return storesDynamic && !annotated ? "dynamic" : undefined;
  };
}

/** Exclude forwarding until the public ABI can join imports and re-exports to their source-owned homes (#7685 b). */
function entryExportsOnlyLocalBindings(checker: ts.TypeChecker, entry: ts.SourceFile): boolean {
  const module = checker.getSymbolAtLocation(entry);
  if (!module) return false;
  try {
    return checker.getExportsOfModule(module).every((exported) => {
      const target = (exported.flags & ts.SymbolFlags.Alias) !== 0 ? checker.getAliasedSymbol(exported) : exported;
      const declarations = target.declarations ?? [];
      return declarations.length > 0 && declarations.every((declaration) => declaration.getSourceFile() === entry);
    });
  } catch {
    return false;
  }
}

/**
 * A dispatched method can override the scalar result inferred from the library.
 * (#8722) An `await` answers whatever a thenable passes to its resolving function.
 * Otherwise keep number, boolean and string parts in the resolver's typed kinds.
 * Existing any and unknown storage comes from #5289 and needs no new provenance.
 */
function holdsUntypedValue(checker: ts.TypeChecker, declaration: NamedVariableDeclaration): boolean {
  const type = checker.getTypeAtLocation(declaration.name);
  // A mutable primitive method can return any value, even when its library signature
  // says number or boolean. Match the dispatch decision used by lowerMethodCall.
  const init = declaration.initializer && skipOuterExpressions(declaration.initializer);
  if (
    init &&
    ts.isCallExpression(init) &&
    ts.isPropertyAccessExpression(init.expression) &&
    (type.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)) !== 0 &&
    primitiveRealmMethodCall(init.expression, checker)
  )
    return true;
  if (init && suspendsAtAwait(init)) return true;
  const excluded =
    ts.TypeFlags.NumberLike |
    ts.TypeFlags.BooleanLike |
    ts.TypeFlags.StringLike |
    ts.TypeFlags.Any |
    ts.TypeFlags.Unknown;
  return (type.isUnion() ? type.types : [type]).every((part) => (part.flags & excluded) === 0);
}

function isNamedBinding(
  declaration: IrModuleBindingDeclaration,
): declaration is NamedVariableDeclaration | BindingLeaf {
  return ts.isIdentifier(declaration.name);
}
