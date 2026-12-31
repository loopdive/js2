import { expect, it, vi } from "vitest";
import * as nativeValues from "../src/backend/wasmgc/resources/native-values.js";
import { prepareWholeIrProgram } from "../src/ir/prepared-program/program-preparation.js";
import { encodePreparedIrProgram, decodePreparedIrProgram } from "../src/ir/prepared-program/program-codec.js";
import { sourceInput } from "./helpers/typed-program-fixtures.js";
import { collectNativeStringValueDemands } from "../src/ir/program/native-string-value-demands.js";
import { deriveNativeValueResourcePlan } from "../src/ir/program/native-value-resources.js";
import {
  planNativeStringValuePhysical,
  reserveNativeStringValueResources,
  fillNativeStringValueResources,
  requireCompletedNativeStringValues,
} from "../src/backend/wasmgc/program/native-string-values.js";
import { createEmptyModule } from "../src/ir/types.js";
import { emitBinary } from "../src/emit/binary.js";
import { PhysicalModuleReservations } from "../src/wasm/physical/module-reservations.js";
import { requireProgram } from "./helpers/typed-program-fixtures.js";
import {
  requireNativeStringLiteral,
  reserveNativeStringLiteralTypes,
} from "../src/backend/wasmgc/resources/native-string-literals.js";

for (const replay of [false, true])
  for (const utf8Storage of [false, true]) {
    it(`aggregate consumes the completed value producer, replay=${replay}, UTF8=${utf8Storage}`, async () => {
      const policy = {
        backend: "wasmgc",
        target: "standalone",
        stringConst: { storage: "native" },
        stringConcat: { concat: "native" },
        numberBoundary: { box: "unsupported", unbox: "native" },
      } as const;
      const original = requireProgram(
        prepareWholeIrProgram({
          ...sourceInput({
            "./entry.ts":
              'export function parse(s: string): number { return +s; } export function literal(): string { return "42"; }',
          }),
          policy,
          nativeStringValueProjection: "standalone-native",
        }),
      );
      const program = replay ? decodePreparedIrProgram(encodePreparedIrProgram(original)) : original;
      const projection = program.runtime[0]!,
        demands = collectNativeStringValueDemands(program, projection);
      const planned = planNativeStringValuePhysical(demands, { representation: "native-string", utf8Storage });
      if (planned.kind !== "planned") throw new Error(JSON.stringify(planned));
      const valueRequirements = deriveNativeValueResourcePlan(program, projection, "native-string");
      const module = createEmptyModule(),
        tx = new PhysicalModuleReservations(module);
      const types = reserveNativeStringLiteralTypes(tx, planned.plan.key, utf8Storage);
      const pack = reserveNativeStringValueResources(tx, { demands, plan: planned.plan, valueRequirements }, types);
      if (!pack.number) throw new Error("genuine unbox source must select numeric resources");
      const probe = tx.reserveFunction("completion:probe", "completionProbe", {
        params: [],
        results: [{ kind: "f64" }],
      });
      tx.freezeReservations();
      fillNativeStringValueResources(tx, pack);
      expect(requireCompletedNativeStringValues(tx, pack)).toBe(pack);
      const sentinel = new Error("value producer completion omitted");
      const spy = vi.spyOn(nativeValues, "requireCompletedNativeValues").mockImplementation(() => {
        throw sentinel;
      });
      try {
        let caught: unknown;
        try {
          requireCompletedNativeStringValues(tx, pack);
        } catch (error) {
          caught = error;
        }
        expect(caught).toBe(sentinel);
        expect(spy).toHaveBeenCalledTimes(1);
        const [actualTx, actualPack, actualRequirements, actualDependencies] = spy.mock.calls[0]!;
        expect(actualTx).toBe(tx);
        expect(actualPack).toBe(pack.number.values);
        expect(actualRequirements).toBe(valueRequirements);
        expect(actualDependencies.strings.kind).toBe("native-string");
        if (actualDependencies.strings.kind !== "native-string") throw new Error("expected real scanner dependency");
        expect(actualDependencies.strings.stringPack).toBe(pack.strings);
        expect(actualDependencies.strings.scanner).toBe(pack.number.scanner);
      } finally {
        spy.mockRestore();
      }
      expect(requireCompletedNativeStringValues(tx, pack)).toBe(pack);
      const demand = planned.plan.literalRequirements.literals.find((row) => row.value === "42");
      if (!demand) throw new Error("source literal must survive preparation");
      const literal = requireNativeStringLiteral(tx, pack.strings, "42", demand.encoding);
      if (literal.kind !== "global") throw new Error("short source literal uses a real global");
      tx.fillFunction(probe, {
        locals: [],
        body: [
          { op: "global.get", index: tx.physicalIndex(literal.global) },
          { op: "extern.convert_any" },
          { op: "call", funcIdx: pack.number.values.functions.unboxNumber.handle },
        ],
      });
      tx.defineExport("completion:export", "probe", probe);
      tx.seal();
      expect(requireCompletedNativeStringValues(tx, pack)).toBe(pack);
      const { instance } = await WebAssembly.instantiate(emitBinary(module) as BufferSource, {});
      expect((instance.exports.probe as () => number)()).toBe(42);
    });
  }
