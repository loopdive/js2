// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the names and families of a program say about how its agent runs: whether it waits, blocks or shares bytes. */
import type { ts } from "../../ts-api.js";
import { AGENT_ENTRIES } from "../../shared/contracts/agent-entries.js";
import {
  ASYNC_CONTEXT_ENTRY,
  PROMISE_HOOKS_ENTRY,
  TRACK_REJECTIONS_ENTRY,
} from "../../shared/contracts/promise-members.js";
import { holdsWaiters, type RealmFamily } from "../program/builtin-prototype-keys.js";
import { emulatesUndefined } from "../realm/undefined-emulation-entry.js";

/** The facts that hold, as the properties a {@link ProgramObjects} has only then. */
export const whereTrue = <Fact extends string>(
  facts: Readonly<Record<Fact, boolean>>,
): { readonly [F in Fact]?: true } =>
  Object.fromEntries(Object.entries(facts).filter(([, holds]) => holds)) as {
    readonly [F in Fact]?: true;
  };

/** What the compile options say about how the program runs. */
export interface AgentLane {
  readonly moduleNamespaces?: boolean;
  /** (#9157) `ProgramObjects.isCommand`. */
  readonly isCommand?: boolean;
  /** (#9257) The program returns to its host instead of waiting: `ProgramObjects.yieldsToHost` where it has waiters. */
  readonly yieldsToHost?: boolean;
}

/** (#10122) Whether the program names the bytes of a shared buffer, or takes some by their name. */
export const namesSharedBytes = (identifiers: ReadonlySet<string>): boolean =>
  [AGENT_ENTRIES.sharedBufferName, AGENT_ENTRIES.sharedBufferNamed].some((name) => identifiers.has(name));

/** What the `identifiers` and `families` of a program say about how its agent runs. */
export const entryFacts = (
  sourceFiles: readonly ts.SourceFile[],
  identifiers: ReadonlySet<string>,
  families: ReadonlySet<RealmFamily>,
  { isCommand = false, moduleNamespaces = false, yieldsToHost = false }: AgentLane,
) => {
  const sharesBytes = namesSharedBytes(identifiers);
  return whereTrue({
    isCommand,
    moduleNamespaces,
    schedulesAgents: identifiers.has(AGENT_ENTRIES.scheduler),
    cannotBlock: identifiers.has(AGENT_ENTRIES.cannotBlock),
    tracksPromiseHooks: identifiers.has(PROMISE_HOOKS_ENTRY),
    tracksRejections: identifiers.has(TRACK_REJECTIONS_ENTRY),
    carriesAsyncContext: identifiers.has(ASYNC_CONTEXT_ENTRY),
    emulatesUndefined: emulatesUndefined(identifiers, sourceFiles),
    sharesBytes,
    // A buffer of another program may grow.
    resizableBuffers: sharesBytes,
    // Its thread sleeps itself, so that a waiter of another one can wake it.
    yieldsToHost: yieldsToHost && !sharesBytes && (identifiers.has("queueMicrotask") || holdsWaiters(families)),
  });
};
