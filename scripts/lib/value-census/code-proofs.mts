// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What the finished code of a compile does at each place, as the performance report reads it
// (`provenOperations`, #9513, with the functions of the program that #10784 gave it): the census has no reading of its
// own.
import type { PreparedIrProgram } from "../../../src/ir/program/prepared-contracts.ts";
import { programFunctions } from "../../../src/ir/text/source-units.ts";
import { operationKey, provenOperations, type TypeProof } from "../../../src/ir/text/type-proofs.ts";
import { placeKey } from "./places.mts";

/** `removed`: no instruction of the finished code belongs to the place. */
export type CodeProof = TypeProof | "removed";

/** `isPlace`: which places count, by `placeKey`. */
export function codeProofs(
  program: PreparedIrProgram,
  isPlace: (place: string) => boolean,
): (place: string) => CodeProof {
  const proven = provenOperations(
    program.ir.functions,
    (file, key) => isPlace(placeKey(file, key)),
    programFunctions(program),
  );
  // The report gives the column from 1, and the key has it from 0.
  const proofs = new Map(
    proven.map(({ file, column, proof, ...at }) => [
      placeKey(file, operationKey({ ...at, column: column - 1 })),
      proof,
    ]),
  );
  return (place) => proofs.get(place) ?? "removed";
}
