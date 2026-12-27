// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9315) `import "ses"`: `lockdown` and `harden` of Endo's package, as the realm library `src/stdlib/lockdown`. The
 * package itself needs a compiler at run time, so an installed one is not read.
 */
import { isNonReferenceName } from "../shared/binding-writes.js";
import { isJsonFileModule } from "../shared/contracts/typed-module.js";
import { SES_MODULES, SES_PACKAGE } from "../shared/contracts/ses-package.js";
import { VALUE_BRIDGE_PREFIX } from "../shared/contracts/value-bridge-abi.js";
import type { RealmLibrarySupply } from "../compiler/realm-library-supply.js";
import { LOCKDOWN } from "../stdlib/generated/lockdown-library.js";
import { ts } from "../ts-api.js";
import type { CompileOptions } from "../index.js";
import type { IrPathProgram } from "./compile.js";

/** What an import of the package evaluates, nothing, and the types it brings. */
const TYPES = `export type Harden = <T>(value: T) => T;
export interface LockdownOptions {
  regExpTaming?: "safe" | "unsafe";
  localeTaming?: "safe" | "unsafe";
  consoleTaming?: "safe" | "unsafe";
  errorTaming?: "safe" | "unsafe" | "unsafe-debug";
  errorTrapping?: "platform" | "none";
  unhandledRejectionTrapping?: "report" | "none";
  overrideTaming?: "moderate" | "min" | "severe";
  overrideDebug?: string[];
  stackFiltering?: "concise" | "omit-frames" | "shorten-paths" | "verbose";
  domainTaming?: "safe" | "unsafe";
  evalTaming?: "safe-eval" | "unsafe-eval" | "no-eval" | "safeEval" | "unsafeEval" | "noEval";
  reporting?: "platform" | "console" | "none";
  urlBlobTaming?: "retain" | "remove";
  legacyRegeneratorRuntimeTaming?: "safe";
  dateTaming?: "safe" | "unsafe";
  mathTaming?: "safe" | "unsafe";
  __hardenTaming__?: "safe";
}
export type Lockdown = (options?: LockdownOptions) => void;
declare global {
  var harden: Harden;
  var lockdown: Lockdown;
}
`;

interface SesImports {
  /** The program with a module in the place of the package; the same one where nothing imports it. */
  readonly program: IrPathProgram;
  readonly usesSes: boolean;
  /** What such a program asks for and js2 does not have. */
  readonly refused: readonly { readonly file: string; readonly message: string }[];
}

interface SesImport {
  readonly specifier: string;
  /** By `import()` or `require()`, for which the program would have the package's modules as values. */
  readonly isCall: boolean;
}

const isOfPackage = (specifier: string): boolean =>
  specifier === SES_PACKAGE || specifier.startsWith(`${SES_PACKAGE}/`);

/** What a file that imports the package contains; few others do, so few are parsed for it. */
const QUOTED_PACKAGE = new RegExp(`["'\`]${SES_PACKAGE}["'\`/]`);

function importsOf(name: string, text: string): SesImport[] {
  // (#9681) A JSON module imports nothing, and its text here is not what TypeScript expects under its name.
  if (!QUOTED_PACKAGE.test(text) || isJsonFileModule(name)) return [];
  const imports: SesImport[] = [];
  const add = (specifier: ts.Node | undefined, isCall: boolean): void => {
    if (specifier && ts.isStringLiteralLike(specifier) && isOfPackage(specifier.text))
      imports.push({ specifier: specifier.text, isCall });
  };
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier, false);
    else if (ts.isCallExpression(node) && loadsModule(node.expression)) add(node.arguments[0], true);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true));
  return imports;
}

const loadsModule = (callee: ts.Expression): boolean =>
  callee.kind === ts.SyntaxKind.ImportKeyword || (ts.isIdentifier(callee) && callee.text === "require");

export function provideSes(program: IrPathProgram, { freezeBuiltIns }: CompileOptions): SesImports {
  const imports = Object.entries(program.files).flatMap(([file, text]) =>
    importsOf(file, text).map((found) => ({ file, ...found })),
  );
  if (imports.length === 0) return { program, usesSes: false, refused: [] };
  const module = `${VALUE_BRIDGE_PREFIX}ses.ts`;
  const resolutions = { ...program.resolutions };
  for (const { file, specifier } of imports) resolutions[file] = { ...resolutions[file], [specifier]: module };
  return {
    program: { ...program, files: { ...program.files, [module]: TYPES }, resolutions },
    usesSes: true,
    refused: [
      ...imports
        .filter(({ isCall }) => isCall)
        .map(({ file, specifier }) => ({
          file,
          message: `js2 has ${specifier} only by the statement import "${SES_PACKAGE}", not by import() or require().`,
        })),
      ...imports
        .filter(({ specifier, isCall }) => !isCall && !SES_MODULES.includes(specifier))
        .map(({ file, specifier }) => ({
          file,
          message: `js2 has the modules ${SES_MODULES.join(" and ")} of the package ses, not ${specifier}.`,
        })),
      ...(freezeBuiltIns
        ? [
            {
              file: program.entry,
              message: "The option 'freezeBuiltIns' leaves nothing for lockdown() to change: use one of them.",
            },
          ]
        : []),
    ],
  };
}

const isMemberName = (node: ts.Identifier): boolean =>
  ts.isPropertyAccessExpression(node.parent) && node.parent.name === node;

/** `node` reads `eval` or `Function`, also off an object, but not as the class of an `instanceof` or for its prototype. */
function compilesCode(node: ts.Node): boolean {
  if (ts.isTypeNode(node)) return false;
  if (!ts.isIdentifier(node)) return ts.forEachChild(node, compilesCode) ?? false;
  if (isNonReferenceName(node) && !isMemberName(node)) return false;
  if (node.text === "eval") return true;
  const { parent } = node;
  return (
    node.text === "Function" &&
    !(ts.isBinaryExpression(parent) && parent.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword) &&
    !(ts.isPropertyAccessExpression(parent) && parent.expression === node && parent.name.text === "prototype")
  );
}

/** The library for the program of `sources`, which `provideSes` changed. */
export const lockdownLibrary = (sources: readonly ts.SourceFile[]): RealmLibrarySupply => ({
  library: {
    name: "lockdown",
    globals: ["lockdown", "harden", "Compartment", "assert", "repairIntrinsics", "hardenIntrinsics"],
    members: [],
    freezesBuiltIns: true,
  },
  kind: "source",
  text: `const COMPILES_CODE = ${sources.some(compilesCode)};\n${LOCKDOWN}export {};\n`,
});
