// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** An imported Python module: the TypeScript module for its exports, and its code in the program that imports it. */
import { IrFunctionBuilder } from "../../../ir/builder.js";
import { irUnitFuncRef } from "../../../ir/core/callable-bindings.js";
import type { IrClassShape, IrFunction, IrValueId } from "../../../ir/core/nodes.js";
import { irTypeEquals, type IrType } from "../../../ir/core/types.js";
import type { IrProgramSourcePreparation } from "../../../ir/prepared-program/program-source.js";
import type { ProgramAbiDerivedUnitRecord } from "../../../ir/program/abi.js";
import { AllocSiteRegistry } from "../../../ir/analysis/alloc-registry.js";
import type { IrUnitId } from "../../../shared/contracts/ir-identity.js";
import { createDerivedIrUnitId, createIrSourceId, createIrUnitId } from "../../../shared/contracts/identity-values.js";
import { annotated } from "../annotating/annotated.js";
import { type CodeHome, type ForeignCode, globalBindings, PythonCode } from "../code.js";
import { isLibrary } from "../library.js";
import type { ImportedNames, Statement } from "../syntax.js";
import { EXTERNREF, F64, irTypeOf, isNumeric, STRING } from "../types.js";
import { type BorderType, type Entry, isPython } from "./entries.js";
import { type Exit, Exits } from "./exits.js";
import { facadeOf, type ImportedFile, RAISE, START } from "./facade.js";

const ROLE = "imported-source:python";

export interface ImportedPython {
  /** The TypeScript module that stands for the file. */
  readonly facade: string;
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
}

/**
 * Throws a `PythonCompileError` for a module the frontend refuses. `fileOf` finds what the module imports from other
 * files; `name` is what Python calls the module, unless it is the program's entry.
 */
export function importedPython(
  statements: readonly Statement[],
  fileOf: (statement: ImportedNames) => ImportedFile,
  name: string | undefined,
): ImportedPython {
  const imports = new Map<ImportedNames, ImportedFile>();
  for (const statement of statements)
    if (statement.kind === "from" && !isLibrary(statement)) imports.set(statement, fileOf(statement));
  const foreign = [...imports.values()].flatMap(({ definitions }) => definitions);
  const module = { name, statements: annotated(statements, foreign), imports };
  // The types of the exports are known once the module is translated, here into a program that nobody uses. This also
  // finds all that the frontend refuses, so `join` succeeds.
  const { facade, places } = translated(module, placeholderHome(), placeholderOf);
  return {
    facade,
    places,
    join: (program, fileName) => join(program, fileName, module),
  };
}

/** The function of the facade that stands for an entry or is an exit, as far as the code in Python depends on it. */
interface Place extends Pick<IrFunction, "unitId" | "name" | "resultTypes" | "exported"> {
  readonly params: readonly Pick<IrFunction["params"][number], "name" | "type">[];
}

/** `placeOf` answers undefined for an entry that the program does not reach. */
function translated(
  { name, statements, imports }: Module,
  home: CodeHome,
  placeOf: (border: Entry | Exit) => Place | undefined,
  numberArrays?: IrClassShape,
) {
  const exits = new Exits();
  const foreign: ForeignCode | undefined = imports.size
    ? {
        definitionsOf: (statement) => imports.get(statement)!.definitions,
        lower: (signature, id) => {
          const exit = exits.add(signature);
          return exitCaller(exit, placeOf(exit)!, id, home);
        },
      }
    : undefined;
  const code = new PythonCode(statements, { ...home, moduleName: name, ...(foreign && { foreign }) });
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
  return {
    facade: text,
    places: new Set(all.map(({ name }) => name)),
    globals: code.globals,
    functions: [...bodies, ...code.functions.map(({ code }) => code!), start],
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
  // The bodies of the entries take the place of the facade's own.
  for (const fn of python.functions) functions.set(fn.unitId, fn);
  const bindings = [...plan.bindings, ...globalBindings(sourceId, python.globals, firstGlobal)];
  return {
    ...program,
    ir: { ...program.ir, functions: [...functions.values()] },
    derivedUnits: [...program.derivedUnits, ...derived],
    startup: program.startup.map((row) => (row === plan ? { ...row, bindings } : row)),
    globals: [...program.globals, ...python.globals],
  };
}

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
