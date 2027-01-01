// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The kernels as functions that Python code can call: C functions, whose numbers become Python's. */
import type { IrFunctionBuilder } from "../../../ir/builder.js";
import { type PlacedFunctions, placeFunctions, segmentsOf } from "../../../link/compiled-functions.js";
import { HOST_KERNELS, PYTORCH } from "../../../shared/contracts/compiled-functions.js";
import type { HostStub } from "../../../shared/contracts/host-stub.js";
import type { DataSegment, ModuleHome } from "../../addressed-module.js";
import { Code, type CValue } from "../../../../packages/frontend-c/src/code.js";
import { COMPLEX_KERNELS } from "../../../stdlib/generated/python-complex.js";
import { CModule, HOSTS } from "../../../../packages/frontend-c/src/module.js";
import { cUnits } from "../../../../packages/frontend-c/src/program.js";
import type { TranslationUnit } from "../../../../packages/frontend-c/src/syntax.js";
import {
  type CType,
  DOUBLE,
  kindOf,
  type PointerType,
  type ScalarType,
  UNSIGNED,
} from "../../../../packages/frontend-c/src/types.js";
import { irTypeOf } from "../../machine-code.js";
import type { ForeignCode } from "../code.js";
import { refuse } from "../diagnostics.js";
import type { Annotation, FunctionDefinition, ImportedNames, Node } from "../syntax.js";
import { F64 } from "../types.js";
import { isComplexKernel } from "./complex-arithmetic.js";
import { PYTORCH_KERNELS } from "./torch/generated/pytorch-kernels.js";

const CPYTHON = "cpython";
const libraries = [
  [PYTORCH, PYTORCH_KERNELS],
  [CPYTHON, COMPLEX_KERNELS],
] as const;
// Give the typed wrapper and the linked C symbol different names.
const symbolOf = (name: string) => (isComplexKernel(name) ? "__cpython_" + name : name);
const FILE = "<kernels>";

export interface KernelOptions {
  /** The host calculates `HOST_KERNELS`, with the program's memory in place. */
  readonly hostKernels?: boolean;
}

/** What the finished module needs for the kernels beside their functions. */
export interface KernelImage {
  /** The functions of the host that they call. */
  readonly hosts: readonly HostStub[];
  /** The functions that are compiled already, and what stands for them. */
  readonly compiled: readonly { functions: PlacedFunctions; stubs: readonly HostStub[] }[];
  /** What the memory holds at the start, and how many bytes the kernels take of it before they ask for more. */
  readonly segments: readonly DataSegment[];
  readonly memorySize: number;
}

export class KernelCode implements ForeignCode {
  readonly module: CModule;
  /** Sees the kernels of all of them. */
  private readonly unit: TranslationUnit;

  constructor(home: ModuleHome, texts: Iterable<string>) {
    const units = cUnits(Array.from(texts, (text) => ({ name: FILE, text })));
    this.unit = units[0]!;
    this.module = new CModule(units, home, [...HOSTS, { prefix: "__cpython_", from: CPYTHON }]);
  }

  begin(builder: IrFunctionBuilder): void {
    this.module.begin(builder);
  }

  /** Translates all that was asked for. */
  finish({ hostKernels = false }: KernelOptions = {}): KernelImage {
    this.module.finish();
    const { hosts, segments, data } = this.module;
    const isInside = ({ from, host }: HostStub) =>
      from === CPYTHON || (from === PYTORCH && !(hostKernels && HOST_KERNELS.has(host)));
    // `snprintf` shares its code with the functions for files, which a kernel never calls: the host needs none of them.
    const isForFiles = ({ from }: HostStub) => from === "wasi_snapshot_preview1";
    const compiled = libraries.flatMap(([name, library]) => {
      const stubs = hosts.filter((stub) => stub.from === name && isInside(stub));
      if (!stubs.length) return [];
      const functions = placeFunctions(
        library,
        stubs.map(({ host }) => host),
        (size, alignment) => data.reserve(size, alignment),
      );
      return [{ functions, stubs }];
    });
    return {
      hosts: hosts.filter((stub) => !isInside(stub) && !isForFiles(stub)),
      compiled,
      segments: [...segments, ...compiled.flatMap(({ functions }) => segmentsOf(functions))],
      memorySize: data.size,
    };
  }

  definitionsOf({ names }: ImportedNames): readonly FunctionDefinition[] {
    return names.map((imported) => {
      const { name, position } = imported;
      const type = this.module.functionType(symbolOf(name), this.unit) ?? refuse(`there is no ${name}`, imported);
      const parameters = type.parameters.map((parameter, index) => ({
        name: `arg${index}`,
        annotation: annotationOf(parameter, imported),
        standard: undefined,
        position,
      }));
      const returns = annotationOf(type.returns, imported);
      return { kind: "function", foreign: "kernel", name, parameters, returns, body: [], position };
    });
  }

  /** The C function behind the conversions of its numbers. */
  lower: ForeignCode["lower"] = ({ name, definition, returns }, begin) => {
    const at = { position: { ...definition.position, file: FILE } };
    const { type, ref } = this.module.function(symbolOf(name), this.unit, at);
    const builder = begin(returns);
    const given = type.parameters.map((_, index) => builder.addParam(`arg${index}`, F64));
    builder.openBlock();
    const code = new Code(builder);
    const converted = (value: CValue, to: CType) => code.converted(value, to, at);
    const args = type.parameters.map((parameter, index) => {
      const number: CValue = { type: DOUBLE, id: given[index]! };
      return converted(isAddress(parameter) ? converted(number, UNSIGNED) : number, parameter).id;
    });
    if (returns !== "None") {
      const result = {
        type: type.returns,
        id: builder.emitCall(ref, args, irTypeOf(kindOf(type.returns as ScalarType))),
      };
      const number = isAddress(type.returns) ? converted(result, UNSIGNED) : result;
      builder.terminate({ kind: "return", values: [converted(number, DOUBLE).id] });
    } else {
      builder.emitCall(ref, args, null);
      builder.terminate({ kind: "return", values: [] });
    }
    return builder.finish();
  };
}

const isAddress = (type: CType): type is PointerType => type.kind === "pointer";

function annotationOf(type: CType, { position }: Node): Annotation {
  if (type.kind === "void") return { kind: "none", position };
  return { kind: "name", name: type.kind === "floating" ? "float" : "int", position };
}
