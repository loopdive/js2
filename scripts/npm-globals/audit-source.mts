// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9067) What the code of one JavaScript file can do to objects that it did not make. */
import ts from "typescript";
import { Audit, type Finding } from "../../src/ir/analysis/object-flow/audit.js";
import { knownTypes } from "../../src/ir/analysis/object-flow/known-types.js";
import { type Shared, sharedIn } from "../../src/ir/analysis/object-flow/provenance.js";

const FILE = "/source.js";

interface Audited {
  readonly findings: Finding[];
  /** Which objects that the file did not make other code gets from it. */
  readonly gaveAway?: Shared;
}

export function auditFile(text: string, isKeyGuarded = false): Audited {
  const options: ts.CompilerOptions = { allowJs: true, noLib: true, noResolve: true, target: ts.ScriptTarget.Latest };
  const source = ts.createSourceFile(FILE, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    fileExists: (name) => name === FILE,
    getSourceFile: (name) => (name === FILE ? source : undefined),
  };
  const program = ts.createProgram([FILE], options, host);
  const audit = new Audit(isKeyGuarded);
  const { flow } = knownTypes(source, program.getTypeChecker(), { audit });
  return { findings: audit.findings, gaveAway: sharedIn(flow.outside.gaveAway) };
}

export const auditSource = (text: string, isKeyGuarded = false): Finding[] => auditFile(text, isKeyGuarded).findings;
