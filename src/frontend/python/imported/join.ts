// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** An imported Python module: the TypeScript module for its exports, and its code in the program that imports it. */
import { IrFunctionBuilder } from "../../../ir/builder.js";
import { irIntrinsicFuncRef, irUnitFuncRef } from "../../../ir/core/callable-bindings.js";
import type { IrClassShape, IrFunction, IrValueId } from "../../../ir/core/nodes.js";
import { irTypeEquals, type IrType } from "../../../ir/core/types.js";
import type { IrProgramSourcePreparation } from "../../../ir/prepared-program/program-source.js";
import type { ProgramAbiDerivedUnitRecord } from "../../../ir/program/abi.js";
import { AllocSiteRegistry } from "../../../ir/analysis/alloc-registry.js";
import { REALM_RAISED_ERROR, REALM_TYPE_ERROR } from "../../../shared/contracts/realm-error-contracts.js";
import type { IrUnitId } from "../../../shared/contracts/ir-identity.js";
import { createDerivedIrUnitId, createIrSourceId, createIrUnitId } from "../../../shared/contracts/identity-values.js";
import { annotated } from "../annotating/annotated.js";
import type { ModuleHome } from "../../addressed-module.js";
import { type CodeHome, type ForeignCode, globalBindings, PythonCode } from "../code.js";
import { isLibrary } from "../library.js";
import type { KernelCode, KernelImage } from "../staged/kernels.js";
import type { ImportedNames, Statement } from "../syntax.js";
import { EXTERNREF, F64, irTypeOf, isNumeric, STRING } from "../types.js";
import { type BorderType, type Entry, isPython } from "./entries.js";
import { type Exit, Exits } from "./exits.js";
import { EXITS, FAIL, facadeOf, type ImportedFile, RAISE, START } from "./facade.js";
import { neededOnlyBy } from "./unreached.js";

const ROLE = "imported-source:python";

export interface ImportedPython {
  /** The TypeScript module that stands for the file. */
  readonly facade: string;
  /** What the finished program needs for the kernels of the module. */
  readonly image?: KernelImage;
  /** `program` with the Python code, where the file `fileName` is the JavaScript form of the facade. */
  join(program: IrProgramSourcePreparation, fileName: string): IrProgramSourcePreparation;
  /** The functions of the facade that get another body with that. */
  readonly places: ReadonlySet<string>;
}

interface Module {
  /** Absent for the program's entry. */
  readonly name: string | undefined;
  readonly statements: readonly Statement[];
  /** The file that each statement imports from. */
  readonly imports: ReadonlyMap<ImportedNames, ImportedFile>;
  readonly kernels: MakeKernels | undefined;
}

/** Makes the C functions that the module can call besides, for a place in a program. */
export type MakeKernels = (home: ModuleHome) => KernelCode;

/**
 * Throws a `PythonCompileError` for a module the frontend refuses. `fileOf` finds what the module imports from other
 * files and nothing for its kernels; `name` is what Python calls the module, unless it is the program's entry.
 */
export function importedPython(
  statements: readonly Statement[],
  fileOf: (statement: ImportedNames) => ImportedFile | undefined,
  name: string | undefined,
  kernels?: MakeKernels,
): ImportedPython {
  const imports = new Map<ImportedNames, ImportedFile>();
  for (const statement of statements) {
    const file = statement.kind === "from" && !isLibrary(statement) && fileOf(statement);
    if (file) imports.set(statement, file);
  }
  const foreign = [...imports.values()].flatMap(({ definitions }) => definitions);
  // Statements with kernels are what an evaluation left, and it gave them their types.
  const module = { name, statements: kernels ? statements : annotated(statements, foreign), imports, kernels };
  // The types of the exports are known once the module is translated, here into a program that nobody uses. This also
  // finds all that the frontend refuses, so `join` succeeds.
  const { facade, places, image } = translated(module, placeholderHome(), placeholderOf);
  return {
    facade,
    places,
    image,
    join: (program, fileName) => join(program, fileName, module),
  };
}

/** The function of the facade that stands for an entry or is an exit, as far as the code in Python depends on it. */
interface Place extends Pick<IrFunction, "unitId" | "name" | "resultTypes" | "exported"> {
  readonly params: readonly Pick<IrFunction["params"][number], "name" | "type">[];
}

/** `placeOf` answers undefined for an entry that the program does not reach. */
function translated(
  { name, statements, imports, kernels: makeKernels }: Module,
  given: CodeHome,
  placeOf: (border: Entry | Exit) => Place | undefined,
  numberArrays?: IrClassShape,
) {
  const exits = new Exits();
  // Python and the kernels number their functions together, as they are asked for.
  let count = 0;
  const home = { ...given, unitId: () => given.unitId(count++) };
  const kernels = makeKernels?.(home);
  const kernelGlobals = kernels?.module.globals ?? [];
  const foreign: ForeignCode | undefined = (imports.size > 0 || kernels) && {
    begin: (builder) => kernels?.begin(builder),
    definitionsOf: (statement) => imports.get(statement)?.definitions ?? kernels!.definitionsOf(statement),
    lower: (signature, id) => {
      if (signature.definition.foreign === "kernel") return kernels!.lower(signature, id);
      const exit = exits.add(signature);
      return exitCaller(exit, placeOf(exit)!, id, home);
    },
  };
  const code = new PythonCode(statements, {
    ...home,
    firstGlobal: home.firstGlobal + kernelGlobals.length,
    moduleName: name,
    ...(foreign && { foreign }),
  });
  code.exposeInstances();
  const start = code.translate();
  const { text, entries } = facadeOf(code, exits.all, [...imports.values()], numberArrays);
  const all = [...entries, startEntry(start)];
  const bodies = all.flatMap((entry) => {
    const place = placeOf(entry);
    return place ? [entryBody(entry, place, code, home)] : [];
  });
  // The entries ask for functions of the prelude and for constructors.
  code.finish();
  const image = kernels?.finish();
  return {
    facade: text,
    places: new Set(all.map(({ name }) => name)),
    image,
    globals: [...kernelGlobals, ...code.globals],
    functions: [
      ...bodies,
      ...[...code.functions, ...(kernels?.module.functions ?? [])].map(({ code }) => code!),
      start,
    ],
  };
}

const PLACEHOLDER = createIrSourceId({ kind: "entry", order: 0, sourceKey: "imported" });
const placeholderUnit = (ordinal: number): IrUnitId =>
  createIrUnitId({ sourceId: PLACEHOLDER, lexicalOwnerId: null, kind: "top-level-function", ordinal });

function placeholderHome(): CodeHome {
  return {
    sourceId: PLACEHOLDER,
    start: { unitId: placeholderUnit(0), name: START },
    storageOwner: placeholderUnit(0),
    allocations: new AllocSiteRegistry(),
    firstGlobal: 0,
    exportsFunctions: false,
    raise: () => {},
    unitId: (ordinal) => placeholderUnit(ordinal + 1),
  };
}

const placeholderOf = ({ name, parameters }: Entry | Exit): Place => ({
  unitId: placeholderUnit(0),
  name,
  params: parameters.map((_, index) => ({ name: `a${index}`, type: EXTERNREF })),
  resultTypes: [EXTERNREF],
  exported: false,
});

function join(program: IrProgramSourcePreparation, fileName: string, module: Module): IrProgramSourcePreparation {
  const { inventory, allocations } = program;
  const sourceId = inventory.sources.find((source) => source.originalFileName === fileName)!.id;
  const units = inventory.terminalUnits.filter((unit) => unit.sourceId === sourceId);
  const functions = new Map(program.ir.functions.map((fn) => [fn.unitId, fn]));
  const functionNamed = (name: string): IrFunction | undefined => {
    const unit = units.find(({ displayName }) => displayName === name);
    return unit && functions.get(unit.id);
  };
  const parentId = units.find(({ kind }) => kind === "module-init")!.id;
  const plan = program.startup.find((row) => row.sourceId === sourceId)!;
  const firstGlobal = 1 + Math.max(-1, ...plan.bindings.map((row) => row.declarationOrdinal));
  const derived: ProgramAbiDerivedUnitRecord[] = [];
  const unitId = (ordinal: number): IrUnitId => {
    const origin = { parentId, role: ROLE, ordinal } as const;
    const id = createDerivedIrUnitId(origin);
    derived.push({ ...origin, id, sourceId, terminalOwnerId: parentId });
    return id;
  };
  const raiser = functionNamed(RAISE)!;
  const home: CodeHome = {
    sourceId,
    start: { unitId: unitId(0), name: "python.<module>" },
    storageOwner: parentId,
    allocations,
    firstGlobal,
    exportsFunctions: false,
    raise: (builder, name, message) => {
      const args = [name, message].map((text) => builder.emitCoerceToExternref(text));
      builder.emitCall(irUnitFuncRef(raiser), args, raiser.resultTypes[0] ?? null);
    },
    unitId: (ordinal) => unitId(ordinal + 1),
  };
  const python = translated(module, home, ({ name }) => functionNamed(name), program.numberArrays);
  // Absent where every value of JavaScript is taken.
  const failure = functionNamed(FAIL);
  const exits = functionNamed(EXITS)!;
  // The bodies of the entries take the place of the facade's own. Then nothing calls the exits all at once.
  const bodies = [
    ...python.functions,
    thrower(raiser, REALM_RAISED_ERROR, allocations),
    ...(failure ? [thrower(failure, REALM_TYPE_ERROR, allocations)] : []),
    unreachable(exits, allocations),
  ];
  const replaced = bodies.flatMap(({ unitId }) => functions.get(unitId) ?? []);
  for (const fn of bodies) functions.set(fn.unitId, fn);
  const unneeded = neededOnlyBy(replaced, functions);
  const derivedUnits = program.derivedUnits.filter(({ id }) => !unneeded.has(id));
  for (const { id } of program.derivedUnits) if (unneeded.has(id)) functions.delete(id);
  const bindings = [...plan.bindings, ...globalBindings(sourceId, python.globals, firstGlobal)];
  return {
    ...program,
    ir: { ...program.ir, functions: [...functions.values()] },
    derivedUnits: [...derivedUnits, ...derived],
    startup: program.startup.map((row) => (row === plan ? { ...row, bindings } : row)),
    globals: [...program.globals, ...python.globals],
  };
}

/** A function at `place` that `write` gives its code, which never returns. */
function endless(
  { unitId, name, params, resultTypes, exported }: Place,
  allocations: AllocSiteRegistry,
  write: (builder: IrFunctionBuilder, ids: readonly IrValueId[]) => void,
): IrFunction {
  const builder = new IrFunctionBuilder({ unitId, name }, resultTypes, exported, allocations);
  const ids = params.map((param) => builder.addParam(param.name, param.type));
  builder.openBlock();
  write(builder, ids);
  builder.terminate({ kind: "unreachable" });
  return builder.finish();
}

const unreachable = (place: Place, allocations: AllocSiteRegistry): IrFunction => endless(place, allocations, () => {});

/**
 * The function at `place`, which throws the error that `maker` builds from its arguments. The error is the runtime's own,
 * so a program that never looks at one needs none of the code for objects.
 */
const thrower = (
  place: Place,
  maker: typeof REALM_RAISED_ERROR | typeof REALM_TYPE_ERROR,
  allocations: AllocSiteRegistry,
): IrFunction =>
  endless(place, allocations, (builder, ids) => {
    const args = ids.map((id) =>
      irTypeEquals(builder.typeOf(id), EXTERNREF) ? id : builder.emitCoerceToExternref(id),
    );
    builder.emitThrow(builder.emitCall(irIntrinsicFuncRef(maker), args, EXTERNREF)!);
  });

const startEntry = (start: IrFunction): Entry => ({
  name: START,
  parameters: [],
  returns: "None",
  code: ({ builder }) => void builder.emitCall(irUnitFuncRef(start), [], null),
});

/** The body of an entry, with the parameters and results that the JavaScript frontend chose for its place. */
function entryBody(
  { parameters, returns, code: lower }: Entry,
  { unitId, name, params, resultTypes, exported }: Place,
  code: PythonCode,
  { allocations }: CodeHome,
): IrFunction {
  const builder = new IrFunctionBuilder({ unitId, name }, resultTypes, exported, allocations);
  const ids = params.map((param) => builder.addParam(param.name, param.type));
  builder.openBlock();
  const args = parameters.map((type, index) => fromJavaScript(builder, ids[index]!, type));
  const body = code.bodyAfterStart(builder);
  code.atBorder(body, () => {
    const result = lower(body, args);
    const [wanted] = resultTypes;
    builder.emitEarlyReturn(wanted ? toJavaScript(builder, result, returns, wanted) : null);
  });
  builder.terminate({ kind: "unreachable" });
  return builder.finish();
}

/** The function `id`, which Python code calls and which calls the exit at its place in the facade. */
function exitCaller(
  { parameters, returns }: Exit,
  place: Place,
  id: Pick<IrFunction, "unitId" | "name">,
  { allocations }: CodeHome,
): IrFunction {
  const results = returns === "None" ? [] : [irTypeOf(returns)];
  const builder = new IrFunctionBuilder(id, results, false, allocations);
  const ids = parameters.map((type, index) => builder.addParam(`a${index}`, irTypeOf(type)));
  builder.openBlock();
  const args = ids.map((id, index) => toJavaScript(builder, id, parameters[index]!, place.params[index]!.type));
  const answer = builder.emitCall(irUnitFuncRef(place), args, place.resultTypes[0] ?? null);
  const values = returns === "None" ? [] : [fromJavaScript(builder, answer!, returns)];
  builder.terminate({ kind: "return", values });
  return builder.finish();
}

const carried = (type: BorderType): IrType => (isPython(type) ? irTypeOf(type) : EXTERNREF);

/** `id`, which the facade has checked. (#9872) No float in Python has the bits that mark a hole in an array. */
function fromJavaScript(builder: IrFunctionBuilder, id: IrValueId, type: BorderType): IrValueId {
  const wanted = carried(type);
  if (type === "float") return builder.emitQuietNumber(numberFrom(builder, id));
  if (irTypeEquals(builder.typeOf(id), wanted)) return id;
  if (type === "bool") return builder.emitIntrinsic("js.value.to_boolean", [id]);
  if (type === "int") return numberFrom(builder, id);
  if (wanted === STRING) return builder.emitIntrinsic("js.value.as_string", [id]);
  return builder.emitFrameHeld(id, wanted);
}

const numberFrom = (builder: IrFunctionBuilder, id: IrValueId): IrValueId =>
  irTypeEquals(builder.typeOf(id), F64) ? id : builder.emitIntrinsic("js.number.unbox", [id]);

function toJavaScript(
  builder: IrFunctionBuilder,
  id: IrValueId | undefined,
  type: Entry["returns"],
  wanted: IrType,
): IrValueId {
  if (id === undefined || type === "None") return builder.emitIntrinsic("js.value.undefined", []);
  if (irTypeEquals(builder.typeOf(id), wanted)) return id;
  if (!isPython(type) || !isNumeric(type)) return builder.emitCoerceToExternref(id);
  return builder.emitIntrinsic(type === "bool" ? "js.boolean.box" : "js.number.box", [id]);
}
