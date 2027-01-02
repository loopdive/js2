// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Compiled code of a session as the typed IR program that the optimizer takes, and what it needs from outside of Python. */
import type { HostStub } from "@loopdive/js2-core/shared/contracts/host-stub.js";
import type { ProgramInput } from "@loopdive/js2-core/frontend/program-input.js";
import type { InstanceType } from "../../classes.js";
import { type ForeignCode, newStruct } from "../../code.js";
import { programOf } from "../../program.js";
import type { Annotation, FunctionDefinition } from "../../syntax.js";
import { OWN } from "./crossing-code.js";
import { ASK, type UnitProgram } from "./unit-code.js";

/** The function of the host that throws if the code has to stop. */
export const PAUSE: HostStub = { name: ASK, host: "pause", from: "session" };

export const unitInput = ({ statements, blanks }: UnitProgram): ProgramInput =>
  programOf(statements, "<compiled>", { exports: (name) => name.startsWith(OWN), foreign: supportCode(blanks) }).input;

const supportCode = (blanks: UnitProgram["blanks"]): ForeignCode => ({
  definitionsOf: ({ names }) =>
    names.map(({ name, position }): FunctionDefinition => {
      const made = blanks.get(name);
      const returns: Annotation = made ? { kind: "name", name: made.text, position } : { kind: "none", position };
      return { kind: "function", foreign: "kernel", name, parameters: [], returns, body: [], position };
    }),
  lower: ({ returns }, begin) => {
    const builder = begin(returns);
    builder.openBlock();
    if (returns === "None") {
      // The host's takes its place. No caller learns anything from raw instructions.
      builder.emitRawWasm([{ op: "nop" }], 0);
      builder.terminate({ kind: "return", values: [] });
    } else builder.terminate({ kind: "return", values: [newStruct(builder, returns as InstanceType)] });
    return builder.finish();
  },
});
