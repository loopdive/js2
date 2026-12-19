// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Compile-time proof that the side backends satisfy the backend contract with their own sink types, the counterpart
// of src/ir/backend/contract-conformance.ts for the product emitters (#3029-S1, split by #8180 so that src/ir does
// not import this folder). Each line fails to compile when its emitter stops satisfying the contract surface.
import type { BackendEmitter } from "../ir/backend/contract.js";
import type { Conforms } from "../ir/backend/contract-conformance.js";
import type { BytecodeEmitter, BytecodeSink } from "./bytecode/bytecode-emitter.js";
import type { PorfforEmitter, PorfforSink } from "./porffor/sink.js";

const bytecodeEmitterConforms: Conforms<BytecodeEmitter, BackendEmitter<BytecodeSink>> = true;
const porfforEmitterConforms: Conforms<PorfforEmitter, BackendEmitter<PorfforSink>> = true;
export const sideBackendEmittersConform: boolean = bytecodeEmitterConforms && porfforEmitterConforms;
