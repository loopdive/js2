// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9909) What a Python file asks for: the modules it imports and the built-in functions that lead outside. Python code
 * has no global object, so its text says all, except where it reads what the interpreter keeps in names like `__globals__`.
 */
import { specifierOf } from "../compiler/python-imports.js";
import { PythonCompileError } from "../../packages/frontend-python/src/diagnostics.js";
import { assignedNames, localNames } from "../../packages/frontend-python/src/names.js";
import { parsePython } from "../../packages/frontend-python/src/parser.js";
import type {
  Expression,
  FunctionDefinition,
  ImportedNames,
  Statement,
} from "../../packages/frontend-python/src/syntax.js";
import { type Reach, reachOfPythonModule, reachOfPythonName } from "./capabilities.js";
import type { PackageFile } from "./package-files.js";

/** Takes what was found, and the lines where nothing can be said. */
export interface PythonNotes {
  reach(reach: Reach): void;
  unknown(what: string, at: { readonly file: string; readonly line: number }): void;
}

type Lambda = Extract<Expression, { readonly kind: "lambda" }>;
type Part = Statement | Expression;

/** Names of the interpreter for what lies behind an object: `__globals__`, or the frame of a generator. */
const INTERNAL = /^(__.*__|(gi|cr|ag|tb)_frame|f_(back|builtins|code|globals|locals))$/;

/** Those that say something about an object or a module and lead to no other. */
const HARMLESS =
  /^__(init|str|repr|len|name|doc|eq|ne|lt|le|gt|ge|hash|bool|iter|next|contains|getitem|setitem|all|version|author|slots)__$/;

/** Modules that others, such as `typing`, have among their own names. */
const MODULE_IN_MODULE = /^_?(os|sys|builtins)$/;

const NOTHING: ReadonlySet<string> = new Set();

/** The files of the package that the Python file imports. */
export function notePythonUses(file: PackageFile, notes: PythonNotes): string[] {
  const loaded: string[] = [];
  const unknown = (what: string, line: number): void => notes.unknown(what, { file: file.name, line });

  const noteName = (name: string, line: number): void => {
    if (INTERNAL.test(name) && !HARMLESS.test(name)) unknown(`reads ${name}`, line);
  };

  const noteMember = (name: string, line: number): void => {
    noteName(name, line);
    if (MODULE_IN_MODULE.test(name)) notes.reach(`code: module ${name}`);
  };

  const noteImport = (statement: ImportedNames): void => {
    const specifier = specifierOf(statement);
    const target = file.target(specifier);
    if (target && "file" in target) loaded.push(target.file);
    else if (target) notes.reach(`packages: ${target.package}`);
    else if (statement.module.startsWith("."))
      unknown(`loads ${statement.module}, which is not in the build`, statement.position.line);
    else {
      for (const each of reachOfPythonModule(statement.module)) notes.reach(each);
      for (const { name } of statement.names) noteMember(name, statement.position.line);
    }
  };

  /** `local` are the names of the functions around `part`. A name of the module can still be the built-in one. */
  const visit = (part: unknown, local: ReadonlySet<string>): void => {
    if (typeof part !== "object" || part === null) return;
    if (Array.isArray(part)) {
      for (const each of part) visit(each, local);
      return;
    }
    const node = part as Part;
    if (node.kind === "from") noteImport(node);
    else if (node.kind === "import") for (const each of reachOfPythonModule(node.module)) notes.reach(each);
    else if (node.kind === "name" && !local.has(node.name)) {
      const reaches = reachOfPythonName(node.name);
      for (const each of reaches) notes.reach(each);
      if (reaches.length === 0) noteName(node.name, node.position.line);
    } else if (node.kind === "attribute") noteMember(node.name, node.position.line);
    if (node.kind === "function" || node.kind === "lambda") {
      // Python evaluates the decorators and the defaults of the parameters outside the function.
      const { body, ...head } = node;
      visit(Object.values(head), local);
      visit(body, namesInside(node, local));
    } else visit(Object.values(node), local);
  };

  try {
    visit(parsePython(file.text), NOTHING);
  } catch (error) {
    if (!(error instanceof PythonCompileError)) throw error;
    unknown("js2 cannot parse the file", error.position.line);
  }
  return loaded;
}

/** The names that functions define, as the code of `node` sees them, which is in one that defines `around`. */
function namesInside(node: FunctionDefinition | Lambda, around: ReadonlySet<string>): ReadonlySet<string> {
  const inside = new Set([...around, ...node.parameters.map(({ name }) => name)]);
  if (node.kind === "lambda") return inside;
  for (const name of assignedNames(node.body).globals) inside.delete(name);
  for (const name of localNames(node.body)) inside.add(name);
  return inside;
}
