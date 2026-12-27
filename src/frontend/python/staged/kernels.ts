// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The kernels as functions that Python code can call: C functions, whose numbers become Python's. */
import type { AllocSiteRegistry } from "../../../ir/analysis/alloc-registry.js";
import { IrFunctionBuilder } from "../../../ir/builder.js";
import { type PlacedFunctions, placeFunctions, segmentsOf } from "../../../link/compiled-functions.js";
import { HOST_KERNELS, PYTORCH } from "../../../shared/contracts/compiled-functions.js";
import type { HostStub } from "../../../shared/contracts/host-stub.js";
import type { DataSegment, ModuleHome } from "../../addressed-module.js";
import { Code, type CValue } from "../../c/code.js";
import { CModule } from "../../c/module.js";
import { cUnits } from "../../c/program.js";
import type { TranslationUnit } from "../../c/syntax.js";
import { type CType, DOUBLE, kindOf, type PointerType, type ScalarType, UNSIGNED } from "../../c/types.js";
import { irTypeOf } from "../../machine-code.js";
import type { ForeignCode } from "../code.js";
import { refuse } from "../diagnostics.js";
import type { Annotation, FunctionDefinition, ImportedNames, Node } from "../syntax.js";
import { F64 } from "../types.js";
import { PYTORCH_KERNELS } from "./torch/generated/pytorch-kernels.js";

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
  readonly compiled: PlacedFunctions;
  readonly compiledStubs: readonly HostStub[];
  /** What the memory holds at the start, and how many bytes the kernels take of it before they ask for more. */
  readonly segments: readonly DataSegment[];
  readonly memorySize: number;
}

export class KernelCode implements ForeignCode {
  readonly module: CModule;
  /** Sees the kernels of all of them. */
  private readonly unit: TranslationUnit;
  private readonly allocations: AllocSiteRegistry;

  constructor(home: ModuleHome, texts: Iterable<string>) {
    const units = cUnits(Array.from(texts, (text) => ({ name: FILE, text })));
    this.unit = units[0]!;
    this.module = new CModule(units, home);
    this.allocations = home.allocations;
  }

  begin(builder: IrFunctionBuilder): void {
    this.module.begin(builder);
  }

  /** Translates all that was asked for. */
  finish({ hostKernels = false }: KernelOptions = {}): KernelImage {
    this.module.finish();
    const { hosts, segments, data } = this.module;
    const isInside = ({ from, host }: HostStub) => from === PYTORCH && !(hostKernels && HOST_KERNELS.has(host));
    // `snprintf` shares its code with the functions for files, which a kernel never calls: the host needs none of them.
    const isForFiles = ({ from }: HostStub) => from === "wasi_snapshot_preview1";
    const compiledStubs = hosts.filter(isInside);
    const compiled = placeFunctions(
      PYTORCH_KERNELS,
      compiledStubs.map(({ host }) => host),
      (size, alignment) => data.reserve(size, alignment),
    );
    return {
      hosts: hosts.filter((stub) => !isInside(stub) && !isForFiles(stub)),
      compiled,
      compiledStubs,
      segments: [...segments, ...segmentsOf(compiled)],
      memorySize: data.size,
    };
  }

  definitionsOf({ names }: ImportedNames): readonly FunctionDefinition[] {
    return names.map((imported) => {
      const { name, position } = imported;
      const type = this.module.functionType(name, this.unit) ?? refuse(`there is no ${name}`, imported);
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
  lower: ForeignCode["lower"] = ({ name, definition, returns }, id) => {
    const at = { position: { ...definition.position, file: FILE } };
    const { type, ref } = this.module.function(name, this.unit, at);
    const hasResult = returns !== "None";
    const builder = new IrFunctionBuilder(id, hasResult ? [F64] : [], false, this.allocations);
    const given = type.parameters.map((_, index) => builder.addParam(`arg${index}`, F64));
    builder.openBlock();
    const code = new Code(builder);
    const converted = (value: CValue, to: CType) => code.converted(value, to, at);
    const args = type.parameters.map((parameter, index) => {
      const number: CValue = { type: DOUBLE, id: given[index]! };
      return converted(isAddress(parameter) ? converted(number, UNSIGNED) : number, parameter).id;
    });
    if (hasResult) {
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
