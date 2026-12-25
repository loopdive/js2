// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9315) `import "ses"`: `lockdown` and `harden` of Endo's package, as the realm library `src/stdlib/lockdown`. The
 * package itself needs a compiler at run time, so an installed one is not read.
 */
import { isNonReferenceName } from "../shared/binding-writes.js";
import { requestedModuleNames } from "../shared/requested-module.js";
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
  evalTaming?: "safe-eval" | "unsafe-eval" | "no-eval";
  reporting?: "platform" | "console" | "none";
  urlBlobTaming?: "retain" | "remove";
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

const importsOf = (name: string, text: string): string[] =>
  text.includes(SES_PACKAGE)
    ? ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true).statements.flatMap((statement) => {
        const specifier =
          ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)
            ? statement.moduleSpecifier
            : undefined;
        return specifier && ts.isStringLiteral(specifier) ? [requestedModuleNames(specifier)[0]!] : [];
      })
    : [];

export function provideSes(program: IrPathProgram, { freezeBuiltIns }: CompileOptions): SesImports {
  const imports = Object.entries(program.files).flatMap(([file, text]) =>
    importsOf(file, text)
      .filter((specifier) => specifier === SES_PACKAGE || specifier.startsWith(`${SES_PACKAGE}/`))
      .map((specifier) => ({ file, specifier })),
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
        .filter(({ specifier }) => !SES_MODULES.includes(specifier))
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
