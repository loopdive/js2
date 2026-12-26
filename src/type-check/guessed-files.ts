// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9622) The files of a program with values in the place of what they get from elsewhere and nothing declares: JSON
// texts, global names that the language does not have, and imports whose code is not there. A namespace
// becomes an object with the exports, since the analysis does not follow it. The code of each file keeps
// its offsets, so that a place in it is the same one as in the program.
import type ts from "typescript";
import { importSpecifier } from "../resolve/module-specifiers.js";
import {
  directlyWrittenIdentifier,
  identifierValueSymbol,
  isNonReferenceName,
  isTypePosition,
} from "../shared/binding-writes.js";
import { ts as api } from "../ts-api.js";
import { isPlain, UNKNOWN_VALUE } from "./declared-values.js";
import type { SourceProgram } from "./program-files.js";
import { TYPED_ARRAYS, withTypedArrays } from "./typed-arrays.js";
import { UsableValues } from "./usable-values.js";
import type { UseGraph } from "../ir/analysis/value-uses/use-graph.js";
import { isTypedArray } from "../ir/analysis/value-uses/guessed-kinds.js";
import type { Library } from "./guessed-program.js";

/** No file of a program has this name. */
const GUESSED = "./js2 guessed.mjs";

const JSON_NAME = "JSON";

/** They belong to a CommonJS module, or to the language in another way than the analysis takes. */
const NOT_GLOBAL = new Set(["module", "exports", "require", "arguments", "undefined"]);

/** What a file gets from elsewhere without an import. */
interface Reads {
  /** Calls of `JSON.parse`. */
  readonly parsed: ts.CallExpression[];
  /** The names that nothing declares. */
  readonly globals: Set<string>;
  /** The constructors of typed arrays. */
  readonly typed: Set<string>;
}

/** `program` itself where it gets nothing of the kind. */
export const withGuessedValues = (program: SourceProgram, library: Library, graph: UseGraph): SourceProgram =>
  new GuessedValues(program, library, graph).program();

class GuessedValues {
  readonly #usable: UsableValues;
  /** The expressions of the module `GUESSED`, by the name under which it exports them. */
  readonly #exports = new Map<string, string>();
  readonly #sources: ReadonlySet<ts.SourceFile>;
  readonly #reads = new Map<ts.SourceFile, Reads>();
  /** Everywhere in the program. */
  readonly #globals = new Map<string, ts.Identifier[]>();
  /** The names of their values in `GUESSED`. */
  readonly #ofGlobals = new Map<string, string>();
  readonly #files: Record<string, string>;
  readonly #resolutions: Record<string, Record<string, string>>;

  constructor(
    private readonly given: SourceProgram,
    private readonly library: Library,
    graph: UseGraph,
  ) {
    this.#usable = new UsableValues(graph);
    this.#sources = new Set(library.known.sources);
    this.#files = { ...given.files };
    this.#resolutions = { ...given.resolutions };
  }

  program(): SourceProgram {
    for (const source of this.library.known.sources) {
      const reads: Reads = { parsed: [], globals: new Set(), typed: new Set() };
      this.#reads.set(source, reads);
      this.#collect(source, reads);
    }
    for (const [source, reads] of this.#reads) this.#change(source, reads);
    if (this.#exports.size > 0) {
      const text = [
        UNKNOWN_VALUE,
        ...this.#usable.makers,
        ...[...this.#exports].map(([name, value]) => `export const ${name} = ${value};`),
      ].join("\n");
      this.#files[GUESSED] = withTypedArrays(text);
    }
    const isChanged = Object.entries(this.#files).some(([name, text]) => this.given.files[name] !== text);
    if (!isChanged) return this.given;
    return { ...this.given, files: this.#files, resolutions: this.#resolutions };
  }

  #collect(node: ts.Node, reads: Reads): void {
    if (isTypePosition(node)) return;
    if (api.isIdentifier(node) && isTypedArray(node.text) && !isNonReferenceName(node) && !this.#isDeclared(node))
      reads.typed.add(node.text);
    else if (api.isIdentifier(node) && this.#isFromElsewhere(node)) {
      reads.globals.add(node.text);
      this.#globals.set(node.text, [...(this.#globals.get(node.text) ?? []), node]);
    } else if (api.isCallExpression(node) && this.#isParse(node)) reads.parsed.push(node);
    api.forEachChild(node, (child) => this.#collect(child, reads));
  }

  #isFromElsewhere(name: ts.Identifier): boolean {
    if (NOT_GLOBAL.has(name.text) || isNonReferenceName(name) || this.#isDeclared(name)) return false;
    // An import cannot be written.
    return directlyWrittenIdentifier(name.parent) !== name && this.library.known.expression(name).open !== undefined;
  }

  /** By the program itself, not only by what TypeScript knows of the environment. */
  #isDeclared(name: ts.Identifier): boolean {
    const declarations = identifierValueSymbol(this.library.checker, name)?.declarations ?? [];
    return declarations.some((each) => this.#sources.has(each.getSourceFile()));
  }

  /** With a second argument, a function of the program changes what the text holds. */
  #isParse({ expression, arguments: given }: ts.CallExpression): boolean {
    if (given.length !== 1 || !api.isPropertyAccessExpression(expression) || expression.name.text !== "parse")
      return false;
    const { expression: holder } = expression;
    return api.isIdentifier(holder) && holder.text === JSON_NAME && !this.#isDeclared(holder);
  }

  #change(source: ts.SourceFile, { parsed, globals, typed }: Reads): void {
    const file = this.library.nameOfFile(source);
    const imports = [...globals].map((name) => `${this.#ofGlobal(name)} as ${name}`);
    let { text } = source;
    const replace = (at: ts.Node, by: string): void => {
      text = text.slice(0, at.getStart(source)) + by.padEnd(at.getWidth(source)) + text.slice(at.end);
    };
    for (const call of parsed) {
      const local = `J$${imports.length.toString(36).padStart(2, "0")}`;
      if (local.length > JSON_NAME.length || text.includes(local)) continue;
      const value = `{ parse: function (text) { return ${this.#usable.ofReads([call])}; } }`;
      imports.push(`${this.#export(value)} as ${local}`);
      replace((call.expression as ts.PropertyAccessExpression).expression, local);
    }
    let modules = 0;
    for (const statement of source.statements) {
      const specifier = importSpecifier(statement);
      if (specifier === undefined || !api.isImportDeclaration(statement) || !statement.importClause) continue;
      const { importClause, moduleSpecifier } = statement;
      const module = this.#moduleFor(file, specifier, importClause);
      // The analysis knows some modules by their name, such as those of Node.js, and does not look for their files.
      const local = `~${modules.toString(36)}`;
      if (!module || local.length > specifier.length) continue;
      modules++;
      const { namedBindings } = importClause;
      if (namedBindings && api.isNamespaceImport(namedBindings)) replace(namedBindings, namedBindings.name.text);
      replace(moduleSpecifier, JSON.stringify(local));
      const added = `./js2 module ${Object.keys(this.#files).length}.mjs`;
      this.#files[added] = module.text;
      this.#resolve(added, module.from, module.from);
      this.#resolve(file, local, added);
    }
    if (imports.length > 0) {
      text += `\n;import { ${imports.join(", ")} } from ${JSON.stringify(GUESSED)};`;
      this.#resolve(file, GUESSED, GUESSED);
    }
    if (typed.size > 0) {
      text += `\n;import { ${[...typed].join(", ")} } from ${JSON.stringify(TYPED_ARRAYS)};`;
      this.#resolve(file, TYPED_ARRAYS, TYPED_ARRAYS);
    }
    this.#files[file] = text;
  }

  #resolve(importer: string, specifier: string, file: string): void {
    this.#resolutions[importer] = { ...this.#resolutions[importer], [specifier]: file };
  }

  /** A module to import instead, which gives a namespace as the default export; undefined where the import can stay. */
  #moduleFor(file: string, specifier: string, clause: ts.ImportClause): { text: string; from: string } | undefined {
    const target = this.given.resolutions?.[file]?.[specifier];
    const namespace = clause.namedBindings && api.isNamespaceImport(clause.namedBindings) && clause.namedBindings;
    if (this.given.declared?.imports[file]?.[specifier] || (namespace && clause.name)) return undefined;
    if (target !== undefined) return namespace ? this.#namespaceOf(target) : undefined;
    const given = namespace ? [`${this.#ofImport(namespace)} as default`] : this.#namesOf(clause);
    return { text: `export { ${given.join(", ")} } from ${JSON.stringify(GUESSED)};`, from: GUESSED };
  }

  #namespaceOf(from: string): { text: string; from: string } | undefined {
    const source = [...this.#sources].find((each) => this.library.nameOfFile(each) === from);
    if (!source) return undefined;
    const names = this.library.exports.exportedNames(source).filter(isPlain);
    const imports = names.map((name, index) => `${name} as export${index}`);
    const properties = names.map((name, index) => `${name}: export${index}`);
    const text = `import { ${imports.join(", ")} } from ${JSON.stringify(from)};\nexport default { ${properties.join(", ")} };`;
    return { text, from };
  }

  #namesOf(clause: ts.ImportClause): string[] {
    const { name, namedBindings } = clause;
    const elements = namedBindings && api.isNamedImports(namedBindings) ? [...namedBindings.elements] : [];
    const named = elements.map((each): [ts.Declaration, string] => [each, (each.propertyName ?? each.name).text]);
    const all: [ts.Declaration, string][] = name ? [[clause, "default"], ...named] : named;
    return all.filter(([, each]) => isPlain(each)).map(([binding, each]) => `${this.#ofImport(binding)} as ${each}`);
  }

  #ofImport(binding: ts.Declaration): string {
    return this.#export(this.#usable.ofBinding(binding));
  }

  #ofGlobal(name: string): string {
    const known = this.#ofGlobals.get(name);
    if (known) return known;
    const made = this.#export(this.#usable.ofReads(this.#globals.get(name)!));
    this.#ofGlobals.set(name, made);
    return made;
  }

  #export(value: string): string {
    const name = `value${this.#exports.size}`;
    this.#exports.set(name, value);
    return name;
  }
}
