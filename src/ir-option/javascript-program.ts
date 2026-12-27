// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8980) The JavaScript form of a TypeScript program, with the way back to the places of its source. */
import type { MultiTypedAST } from "../checker/index.js";
import { normalizeMultiFileName, type ProjectModuleResolutions } from "../checker/multi-file-paths.js";
import { collectModuleInitPopulation } from "../ir/modules/module-init.js";
import { isNodeLibraryFile, moduleFile } from "../shared/contracts/node-library-files.js";
import { ts } from "../ts-api.js";
import { STARTUP_STATEMENT } from "../value-bridge-handles.js";
import type { SourceEdits } from "../checker/source-edits.js";
import { withSourceEdits } from "./source-edit-texts.js";
import { type TypeErasure, typeErasure } from "./typescript-text/erase-types.js";
import { type EditedText, editText, type Place, type TextEdit } from "./edited-text.js";

const TYPESCRIPT = /(?<!\.d)\.(m?)tsx?$/;

export const isTypeScriptName = (name: string): boolean => TYPESCRIPT.test(name);

/** The program's own sources: a declaration has no code, and Node's library brings what it asks for. */
export const ownSources = ({ sourceFiles }: MultiTypedAST): ts.SourceFile[] =>
  sourceFiles.filter(({ fileName, isDeclarationFile }) => !isDeclarationFile && !isNodeLibraryFile(fileName));

/** The name of a file of the program in its JavaScript form. */
const javaScriptName = (name: string): string => name.replace(TYPESCRIPT, ".$1js");

/** A bundled project can acquire synthetic Node modules before erasure.
 * Their specifiers and .js targets stay fixed. Only the importer can move. */
function isBundle(entry: string, keys: readonly string[], resolutions: ProjectModuleResolutions): boolean {
  if (keys.some((name) => name !== entry && !isNodeLibraryFile(name))) return false;
  return Object.entries(resolutions).every(
    ([name, imports]) =>
      (name === entry || isNodeLibraryFile(name)) &&
      Object.entries(imports).every(
        ([specifier, target]) =>
          isNodeLibraryFile(target) &&
          (specifier === target || moduleFile(specifier.replace(/^node\|/, "")) === target),
      ),
  );
}

/** Renaming a partial table could redirect an unlisted import to a mapped
 * target. Keep the original keys for user edges and colliding paths. */
function projectedNames(entry: string, keys: readonly string[], resolutions?: ProjectModuleResolutions) {
  if (resolutions && !isBundle(entry, keys, resolutions)) return undefined;
  const outputs = new Set(keys.map((name) => normalizeMultiFileName(javaScriptName(name))));
  return outputs.size === keys.length ? javaScriptName : undefined;
}

/** Whether a declaration only says that something is there. */
export const isAmbient = (declaration: ts.Declaration): boolean =>
  declaration.getSourceFile().isDeclarationFile ||
  (ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Ambient) !== 0;

interface PlacedSource {
  readonly fileName: string;
  readonly locate: EditedText["locate"];
}

export interface JavaScriptProgram {
  readonly files: Record<string, string>;
  readonly entry: string;
  readonly resolutions?: ProjectModuleResolutions;
  /** The key in `files` of a source that the checker calls `fileName`. */
  nameOf(fileName: string): string;
  /** `row` at the place in the user's source that the JavaScript form comes from; without a line it is the file's. */
  locate<Row extends Place>(row: Row): Row;
}

/** Whether the statements or the static class members of `source` do something when the program starts. */
export function runsAtStart(source: ts.SourceFile): boolean {
  const initializes = (member: ts.ClassElement): boolean =>
    ts.isClassStaticBlockDeclaration(member) ||
    (ts.isPropertyDeclaration(member) &&
      (ts.getCombinedModifierFlags(member) & ts.ModifierFlags.Static) !== 0 &&
      member.initializer !== undefined);
  return (
    !source.isDeclarationFile &&
    (collectModuleInitPopulation(source).length > 0 ||
      source.statements.some((statement) => ts.isClassDeclaration(statement) && statement.members.some(initializes)))
  );
}

/** The source as JavaScript, with a statement for a module that has none; every line that is left stays as it is. */
function javaScriptText(source: ts.SourceFile, program: TypeErasure, stores?: SourceEdits): EditedText {
  const isTypeScript = isTypeScriptName(source.fileName);
  const erasure: readonly TextEdit[] = isTypeScript ? typeErasure(source, program) : [];
  const edits = isTypeScript && stores ? withSourceEdits(source, stores, erasure) : [...erasure];
  const startsNothing =
    !source.isDeclarationFile && ts.isExternalModule(source) && collectModuleInitPopulation(source).length === 0;
  if (startsNothing) edits.push([source.text.length, source.text.length, `\n${STARTUP_STATEMENT}`]);
  return editText(source.text, edits);
}

/** What the caller says about the JavaScript form of a program. */
export interface JavaScriptForm {
  readonly resolutions?: ProjectModuleResolutions;
  /** (#10162) Whether the decorators of its TypeScript files are the older ones (`experimentalDecorators`). */
  readonly olderDecorators?: boolean;
}

export function javaScriptProgram(
  files: Readonly<Record<string, string>>,
  entry: string,
  ast: MultiTypedAST,
  /** (#8930) What the stores into fixed-width number types convert. */
  stores: ReadonlyMap<ts.SourceFile, SourceEdits>,
  { resolutions, olderDecorators = false }: JavaScriptForm = {},
): JavaScriptProgram {
  const sources = new Map(ast.sourceFiles.map((source) => [normalizeMultiFileName(source.fileName), source]));
  const keys = Object.keys(files);
  const rename = projectedNames(entry, keys, resolutions);
  const outputOf = (name: string) => (rename ? rename(name) : name);
  const program: TypeErasure = {
    checker: ast.checker,
    javaScriptName: rename,
    hasEnum: ast.sourceFiles.some(({ text }) => /\benum\b/.test(text)),
    hasJavaScript: ownSources(ast).some(({ fileName }) => !isTypeScriptName(fileName)),
    olderDecorators,
  };
  const placed = new Map<string, PlacedSource>();
  const output: Record<string, string> = {};
  const names = new Map(keys.map((name) => [normalizeMultiFileName(name), outputOf(name)]));
  for (const [name, text] of Object.entries(files)) {
    const source = sources.get(normalizeMultiFileName(name));
    if (!source) {
      output[name] = text;
      continue;
    }
    const outputName = outputOf(name);
    const edited = javaScriptText(source, program, stores.get(source));
    output[outputName] = edited.text;
    if (edited.locate || name !== outputName) {
      placed.set(normalizeMultiFileName(outputName), { fileName: name, locate: edited.locate });
    }
  }
  const edges =
    resolutions && rename
      ? Object.fromEntries(Object.entries(resolutions).map(([name, imports]) => [rename(name), imports]))
      : resolutions;
  return {
    files: output,
    entry: outputOf(entry),
    ...(edges ? { resolutions: edges } : {}),
    nameOf: (fileName) => names.get(normalizeMultiFileName(fileName))!,
    locate(row) {
      const source = row.file === undefined ? undefined : placed.get(normalizeMultiFileName(row.file));
      return source ? { ...(source.locate?.(row) ?? row), file: source.fileName } : row;
    },
  };
}
