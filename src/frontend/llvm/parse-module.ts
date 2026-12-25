// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Reads a module in the text form that `clang -S -emit-llvm` writes. */
import { readInstruction } from "./instructions.js";
import { LlvmReader } from "./reader.js";
import type { Block, LlvmFunction, LlvmGlobal, LlvmModule, LlvmParameter, Statement } from "./syntax.js";

/** What stands before the type of a function or a variable. */
const LINKAGE = new Set(
  (
    "private internal external linkonce_odr linkonce weak weak_odr common available_externally dso_local dso_preemptable " +
    "hidden protected default unnamed_addr local_unnamed_addr externally_initialized noundef fastcc ccc noalias nonnull " +
    "signext zeroext thread_local extern_weak appending"
  ).split(" "),
);
const KERNEL = /^!\d+ = !\{ptr @([-\w$.]+|"[^"]+"), !"kernel", i32 1\}/gm;
const EXCEPTION_CLAUSES = ["cleanup", "catch", "filter"];

function readParameters(reader: LlvmReader): { parameters: LlvmParameter[]; variadic: boolean } {
  let variadic = false;
  reader.expect("(");
  const parameters = reader.list(")", (): LlvmParameter | undefined => {
    variadic = reader.takes("...");
    if (variadic) return undefined;
    const type = reader.type();
    const { byValue } = reader.attributes();
    return { name: reader.next.kind === "local" ? reader.take().text : "", type, byValue };
  });
  return { parameters: parameters.filter((parameter) => parameter !== undefined), variadic };
}

function readStatement(reader: LlvmReader): Statement {
  const { line, kind } = reader.next;
  const result = kind === "local" ? reader.take().text : undefined;
  if (result !== undefined) reader.expect("=");
  const instruction = readInstruction(reader);
  const { kind: read } = instruction;
  if (read !== "switch") reader.skipLine(read === "call" && instruction.next ? line + 1 : line);
  else reader.skipLine();
  if (read === "landing") while (EXCEPTION_CLAUSES.includes(reader.next.text)) reader.skipLine();
  return { result, instruction, line };
}

/** The first block has no label where its name is a number: the one behind those of the parameters. */
function readBlocks(reader: LlvmReader, first: string): Block[] {
  const blocks: { name: string; statements: Statement[] }[] = [];
  reader.expect("{");
  while (!reader.takes("}")) {
    const label = reader.labelBefore();
    if (label !== undefined || blocks.length === 0) blocks.push({ name: label ?? first, statements: [] });
    else blocks.at(-1)!.statements.push(readStatement(reader));
  }
  return blocks;
}

function readFunction(reader: LlvmReader, defined: boolean): LlvmFunction {
  const { line } = reader.take();
  reader.skipWords(LINKAGE);
  reader.attributes();
  const returns = reader.type();
  const name = reader.name("global");
  const { parameters, variadic } = readParameters(reader);
  if (!defined) {
    reader.skipLine(line);
    return { name, returns, parameters, variadic, blocks: undefined, line };
  }
  while (reader.next.text !== "{") reader.take();
  return { name, returns, parameters, variadic, blocks: readBlocks(reader, String(parameters.length)), line };
}

function readGlobal(reader: LlvmReader): LlvmGlobal | undefined {
  const { text: name, line } = reader.take();
  reader.expect("=");
  let external = false;
  let space = 0;
  while (reader.next.text !== "global" && reader.next.text !== "constant") {
    if (reader.next.text === "alias" || reader.next.kind === "end") {
      reader.skipLine(line);
      return undefined;
    }
    external ||= reader.next.text === "external" || reader.next.text === "extern_weak";
    if (reader.next.text === "addrspace") space = reader.addressSpace();
    else reader.take();
  }
  reader.take();
  const type = reader.type();
  const initializer = external ? undefined : reader.operand(type);
  let alignment = 1;
  while (reader.next.line === line && reader.next.kind !== "end")
    if (reader.takes("align")) alignment = reader.integer();
    else reader.take();
  return { name, type, space, initializer, alignment };
}

export function parseLlvm(text: string): LlvmModule {
  const reader = new LlvmReader(text);
  const functions = new Map<string, LlvmFunction>();
  const globals = new Map<string, LlvmGlobal>();
  while (reader.next.kind !== "end") {
    const { kind, text: word } = reader.next;
    if (kind === "global") {
      const variable = readGlobal(reader);
      if (variable) globals.set(variable.name, variable);
    } else if (kind === "word" && (word === "define" || word === "declare")) {
      const read = readFunction(reader, word === "define");
      functions.set(read.name, read);
    } else reader.skipLine();
  }
  const kernels = new Set(Array.from(text.matchAll(KERNEL), ([, name]) => name!.replaceAll('"', "")));
  return { functions, globals, kernels };
}
