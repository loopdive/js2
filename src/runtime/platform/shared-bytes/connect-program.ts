// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10122) How a finished program reaches the functions of the memory that it shares with others. */
import {
  SHARED_BYTES,
  SHARED_BYTES_IMPORT,
  type SharedBytesFunction,
  sharedBytesStub,
} from "../../../shared/contracts/shared-bytes.js";
import {
  THREAD_HOST_CONTRACT,
  THREAD_HOST_FUNCTION,
  THREAD_HOST_IMPORT,
} from "../../../shared/contracts/thread-host.js";
import type { HostStub } from "../../../shared/contracts/host-stub.js";
import type { LoweredInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { connectHosts, openModule } from "../host-functions.js";

/** The functions of the program that stand for them, all of them or none, and for the host of its threads. */
function stubsOf({ functions }: PhysicalModuleStorage<LoweredInstr>): HostStub[] {
  const stubs = (end: string, host: string, from: string): HostStub[] =>
    functions.filter(({ name }) => name.endsWith(end)).map(({ name }) => ({ name, host, from }));
  return [
    ...(Object.keys(SHARED_BYTES) as SharedBytesFunction[]).flatMap((host) =>
      stubs(sharedBytesStub(host), host, SHARED_BYTES_IMPORT),
    ),
    ...stubs(THREAD_HOST_CONTRACT, THREAD_HOST_FUNCTION, THREAD_HOST_IMPORT),
  ];
}

/** Whether {@link connectSharedBytes} changes `program`. */
export const usesSharedBytes = (program: PhysicalModuleStorage<LoweredInstr>): boolean => stubsOf(program).length > 0;

/** `program` with imports for them; the same program where it shares no bytes. Else its instructions are used up. */
export function connectSharedBytes<M extends PhysicalModuleStorage>(program: M): M {
  const stubs = stubsOf(program);
  if (!stubs.length) return program;
  const module = openModule(program);
  connectHosts(module, stubs);
  return module;
}
