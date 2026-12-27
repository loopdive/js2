// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10122) How a finished program reaches the functions of the memory that it shares with others. */
import {
  SHARED_BYTES,
  SHARED_BYTES_IMPORT,
  type SharedBytesFunction,
  sharedBytesStub,
} from "../../../shared/contracts/shared-bytes.js";
import type { HostStub } from "../../../shared/contracts/host-stub.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { connectHosts, openModule } from "../host-functions.js";

/** The functions of the program that stand for them: all of them, or none. */
const stubsOf = ({ functions }: PhysicalModuleStorage): HostStub[] =>
  (Object.keys(SHARED_BYTES) as SharedBytesFunction[]).flatMap((host) =>
    functions
      .filter(({ name }) => name.endsWith(sharedBytesStub(host)))
      .map(({ name }) => ({ name, host, from: SHARED_BYTES_IMPORT })),
  );

/** `program` with imports for them; the same program where it shares no bytes. Else its instructions are used up. */
export function connectSharedBytes<M extends PhysicalModuleStorage>(program: M, hasClock: boolean): M {
  const stubs = stubsOf(program);
  if (!stubs.length) return program;
  if (!hasClock) throw new Error("A program that shares buffers with other threads needs a host with a clock.");
  const module = openModule(program);
  connectHosts(module, stubs);
  return module;
}
