// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The parts of the source objects that only some programs ask for, each with types, globals and several functions of its
 * own, so that no `OwnHelper` row fits: the function it `serves` a contract with is the helper of the contract's adapter.
 */
import type { OrdinaryObjectRuntimeFeature } from "../../../ir/runtime/contracts/manifest.js";
import type {
  FunctionReservation,
  GlobalReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import { literalKey } from "./native-builtin-function-requests.js";
import { fillJsonParser, reserveJsonParser } from "./native-json-parse.js";
import { fillJsonPlainWriter, reserveJsonPlainWriter } from "./native-json-plain.js";
import { fillSharedCharacters, reserveSharedCharacters } from "./native-shared-characters.js";
import type { NativeSourceObjectDependencies, NativeSourceObjectFeature } from "./native-source-objects.js";
import { fillStatefulNumbers, reserveStatefulNumbers } from "./native-stateful-numbers.js";
import { fillStringCase, reserveStringCase } from "./native-string-case.js";

export const TO_JSON = "toJSON";

interface SourceObjectPart {
  readonly functions: readonly FunctionReservation[];
  readonly types?: readonly TypeReservation[];
  readonly globals?: readonly GlobalReservation[];
  readonly serves: readonly (readonly [NativeSourceObjectFeature, FunctionReservation])[];
  readonly fill: (numberToString: FunctionReservation | undefined) => void;
}

export type SourceObjectParts = ReturnType<typeof reserveSourceObjectParts>;
export function reserveSourceObjectParts(
  tx: PhysicalModuleReservations,
  realmKey: string,
  features: readonly OrdinaryObjectRuntimeFeature[],
  dependencies: NativeSourceObjectDependencies,
) {
  const where = <T>(feature: NativeSourceObjectFeature, reserve: (...input: PartInput) => T): T | undefined =>
    features.includes(feature) ? reserve(tx, realmKey, dependencies) : undefined;
  const json = where("js.object.json-parse", reserveJsonParser);
  const plain = where("js.object.json-plain-text", reserveJsonPlainWriter);
  const casing = reserveStringCase(tx, realmKey, dependencies, features);
  const withCharacters = (["js.object.string-substring", "js.object.text-of-unit"] as const).filter((feature) =>
    features.includes(feature),
  );
  const characters = withCharacters[0] && where(withCharacters[0], reserveSharedCharacters);
  const numbers = reserveStatefulNumbers(tx, realmKey, features);
  const parts: readonly (SourceObjectPart | undefined)[] = [
    json && {
      functions: Object.values(json.f),
      types: json.types,
      serves: [
        ["js.object.json-parse", json.f.text],
        ["js.object.json-record", json.f.field],
      ],
      fill: () => fillJsonParser(tx, json, dependencies),
    },
    plain && {
      functions: Object.values(plain.functions),
      types: plain.types,
      globals: Object.values(plain.globals),
      serves: [["js.object.json-plain-text", plain.functions.text]],
      fill: (numberToString) => {
        if (!numberToString) throw new Error("native source objects: the JSON writer requires the number formatter");
        fillJsonPlainWriter(tx, plain, dependencies, literalKey(tx, dependencies)(TO_JSON), numberToString);
      },
    },
    casing && {
      functions: casing.functions,
      types: [casing.array],
      globals: casing.globals.map(({ token }) => token),
      serves: casing.mappings.map(({ feature, fn }) => [feature, fn]),
      fill: () => fillStringCase(tx, casing, dependencies),
    },
    characters && {
      functions: [characters.text],
      types: [characters.type],
      globals: [characters.global],
      serves: withCharacters.map((feature) => [feature, characters.text]),
      fill: () => fillSharedCharacters(tx, characters),
    },
    {
      functions: numbers.map(({ next }) => next),
      globals: numbers.map(({ state }) => state),
      serves: numbers.map(({ feature, next }) => [feature, next]),
      fill: () => fillStatefulNumbers(tx, numbers),
    },
  ];
  return { json, plain, requested: parts.filter((part) => part !== undefined) };
}
type PartInput = [PhysicalModuleReservations, string, NativeSourceObjectDependencies];
