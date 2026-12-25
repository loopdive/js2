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
 * (#7831) A top-level `let`/`const` of a type the resolver has no typed storage for, (#8413) a Map too, or (#8508) one of
 * whose values, the first or a later store, may be the dynamic value or of another type, has the same `dynamic` home on
 * that lane. The binding's TDZ global, not a reads proof, guards a read before its initializer.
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
import { isJsPropertyDeclarationTarget } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { type NamedVariableDeclaration, scriptVarReadsFollowInitializer } from "./module-binding-script-var.js";
import {
  type IrModuleBindingDeclaration,
  type IrScriptVarHome,
  moduleBindingDeclarations,
  sourceModuleExportsSymbol,
} from "./module-bindings.js";
import { IrUnsupportedError } from "../outcomes.js";
import { moduleDeclares } from "./module-declares.js";
import { programParts } from "../realm-library/program-parts.js";
import type { ModuleExports } from "./module-export-resolution.js";

/** The types a `let`/`const` has a typed global for: none for a union of them, a BigInt or (#8769) a string. */
const TYPED_LEXICAL_STORAGE = ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike;

/**
 * The `scriptVarHome` and (#7831) `lexicalHome` resolver options of a pipeline whose IR owns every top-level
 * binding's storage, over the
 * program's `startupSources`: every source but its literal dynamic-code sources (#7363 A3, #7487). Every script of a
 * program shares one global scope, and the reads proof walks only the declaration's file, so a typed home needs that
 * file to be the program's only startup source: a read in another script or module that runs first would otherwise
 * go unseen. The dynamic home needs it too: each script's module-init stores the hoisted `undefined` into its own
 * globals, so a script that runs first would read the carrier's null. (#7715, #7685, #8569) A module's bindings meet both
 * rules (`ownsStartup`): its initializer runs before its readers, or (#9042) on an import cycle a `let` or `const` has
 * its TDZ slot and a `var` that is read early the dynamic home, which holds `undefined` before any module runs. A called
 * eval source declares nothing; a `Function` source declares only its function, under a synthesized name no other code
 * spells. Neither stores into an identifier (a text that does is no site, `literal-dynamic-code.ts`: the write walks see
 * only the declaring file), so neither stores a hoisted `undefined`, owns a binding asked about here or writes
 * one. An eval source runs only from its site, after the startup source's prologue; a function source's body only
 * when the value its site makes is called. Their reads break no proof: the site names `eval` or `Function`, so its
 * file has no typed home (`sourceRunsDynamicCode`).
 * `storesDynamic` (the lane's dynamic provenance, absent without a carrier) says whether a store may be the
 * dynamic value. (#9099) `holdsScalar`: another proof that no read finds the `undefined` from before the initializer.
 */
export function irOwnedScriptVarHome(
  checker: ts.TypeChecker,
  startupSources: readonly ts.SourceFile[],
  { mayBeReadEarly }: Pick<ModuleExports, "mayBeReadEarly">,
  storesDynamic?: (declaration: ts.VariableDeclaration) => boolean,
  entrySource?: ts.SourceFile,
  holdsScalar: (declaration: ts.VariableDeclaration) => boolean = () => false,
): (declaration: IrModuleBindingDeclaration) => IrScriptVarHome | undefined {
  // (#8373) A realm library is the sole source of its own part, and leaves the program's sole source the sole one.
  const soleSources = new Set(programParts(startupSources).flatMap((part) => (part.length === 1 ? part : [])));
  const presentsExports =
    storesDynamic !== undefined && entrySource !== undefined && entryExportsOnlyLocalBindings(checker, entrySource);
  // (#7715, #8569) Importers read the same source-owned slot, and the entry presents its own exports. A public
  // forwarding boundary still uses the existing ABI.
  const ownsStartup = (declaration: NamedVariableDeclaration | BindingLeaf): boolean => {
    const source = declaration.getSourceFile();
    const binding = checker.getSymbolAtLocation(declaration.name);
    return (
      soleSources.has(source) ||
      (ts.isExternalModule(source) &&
        binding !== undefined &&
        (presentsExports || !sourceModuleExportsSymbol(source, binding, checker)))
    );
  };
  return (declaration) => {
    if (!isNamedBinding(declaration)) return undefined;
    const leaf = ts.isBindingElement(declaration);
    // (#7831) A `let`/`const` stores no hoisted `undefined` and has one declarator: only the startup and store rules.
    // (#7953) A pattern leaf holds what a [[Get]] answered, whatever the checker types it.
    if (moduleBindingLexicalFlags(declaration) !== 0) {
      const { flags } = checker.getTypeAtLocation(declaration.name);
      const typed = (flags & TYPED_LEXICAL_STORAGE) !== 0;
      // (#8769) A string has no other home, and it stores no hoisted `undefined`, so a script that runs first reads no
      // null.
      const owned = ownsStartup(declaration) || (!leaf && (flags & ts.TypeFlags.StringLike) !== 0);
      return storesDynamic &&
        owned &&
        (leaf || (declaration.type === undefined && (!typed || storesDynamic(declaration))))
        ? "dynamic"
        : undefined;
    }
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
    const type = checker.getTypeAtLocation(declaration.name);
    // A TypeScript annotation other than `any` is the binding's contract: the binding gets the typed home or none,
    // never the dynamic one. A store of a value the checker types `any` into it is then refused by the resolver's
    // retype rule ("unsupported"), which names the binding.
    const annotated = !leaf && declaration.type !== undefined && type !== checker.getAnyType();
    const owned = ownsStartup(declaration);
    const early = storesDynamic !== undefined && mayBeReadEarly(declaration);
    if (early && (annotated || !owned))
      throw new IrUnsupportedError(
        "type-resolution-unsupported",
        "build",
        `module var ${declaration.name.text} may be read before its module has run and has no home that is undefined`,
      );
    // A script `var` of a non-writable global value property never stores; a module's of that name keeps the
    // resolver's scalar rule.
    if (!owned || GLOBAL_CONSTANTS.has(declaration.name.text)) return undefined;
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
    if (
      !early &&
      (type.flags & (ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike)) !== 0 &&
      (scriptVarReadsFollowInitializer(checker, declaration) || holdsScalar(declaration)) &&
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
  // (#8894) A Script exports nothing; the modules beside it are those its `import()` loads.
  if (!module) return true;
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

function isNamedBinding(
  declaration: IrModuleBindingDeclaration,
): declaration is NamedVariableDeclaration | BindingLeaf {
  return ts.isIdentifier(declaration.name);
}
