/**
 * Test262 pool — manages persistent fork processes for compile + execute.
 * Uses child_process.fork (separate OS processes) instead of worker threads.
 * When a process exits, the OS reclaims ALL its memory (RSS, JIT code, etc.).
 *
 * Usage:
 *   const pool = new CompilerPool(4);
 *   const result = await pool.runTest(source, { target: "standalone", ... });
 *   await pool.shutdown();
 */
import { fork, type ChildProcess } from "child_process";
import { join } from "path";
import {
  capturePreparedJobRequest,
  validatePreparedExecutionJobResponse,
  capturePreparedFrontendJobExpectation,
  validatePreparedFrontendJobResponse,
} from "./test262-prepared-request.mjs";

const validatedPreparedResults = new WeakMap<object, Readonly<Record<string, unknown>>>();
const deliveredCompilerResults = new WeakMap<object, Readonly<Record<string, unknown>>>();
/** Reporting only: foreign/cloned result packets cannot mint validated execution identity. */
export function test262CompilerResultMetadata(result: object): Readonly<Record<string, unknown>> {
  return deliveredCompilerResults.get(result) ?? Object.freeze({ compilerAttempts: 0 });
}

/** The one request of every job (#8896). */
const WHOLE_PROGRAM_REQUEST = { kind: "prepared-program-required", version: 1 } as const;

/** Result from runTest() — full compile+execute cycle */
export interface TestResult {
  status: "pass" | "fail" | "compile_error" | "compile_timeout" | "skip";
  error?: string;
  imports?: string[];
  hostImportLeakClass?: string;
  reachedTest?: boolean;
  compileMs?: number;
  execMs?: number;
  instantiateError?: boolean;
  isException?: boolean;
  runtimeNegativePass?: boolean;
  runtimeNegativeNoThrow?: boolean;
  /** Frontend-only rejection DATA; never evidence that IR was emitted or executed. */
  preparedFrontendReport?: Readonly<Record<string, unknown>>;
  /** (#7354 U) The functions whose body is the run-time abort. */
  abortBodies?: readonly { readonly name: string; readonly line: number; readonly detail: string }[];
  /** (#8657) A sampled file only: whether the Prepared self-checks ran on it. */
  preparedSelfChecks?: boolean;
  recycle?: boolean;
}

interface PendingJob {
  id: number;
  resolve: (result: any) => void;
}

interface ForkState {
  proc: ChildProcess;
  busy: boolean;
  ready: boolean;
  active?: {
    job: QueueItem;
    timer: ReturnType<typeof setTimeout>;
  };
}

interface ChildLifetime {
  identity: number;
  errors: unknown[];
  signals: { signal: NodeJS.Signals; sent?: boolean; error?: unknown }[];
  exit?: { code: number | null; signal: NodeJS.Signals | null };
}

/** What a test needs beside its source. */
export interface RunTestOptions {
  isNegative?: boolean;
  isRuntimeNegative?: boolean;
  expectedErrorType?: string;
  /** Preserve upstream negative.phase; resolution is not frontend-certified. */
  negativePhase?: "parse" | "early" | "resolution" | "runtime";
  /** Wait for the upstream doneprintHandle completion marker. */
  asyncTest?: boolean;
  /** (#8657) Compile this file with every Prepared self-check on. */
  preparedSelfChecks?: boolean;
  /** Static Test262 module dependencies, keyed by pinned virtual path. */
  fixtureFiles?: Record<string, string>;
  /** (#8894) Literal `import()` fixtures and what they import; null: the file does not exist. */
  dynamicFixtureFiles?: Record<string, string | null>;
  /** Virtual entry path used to resolve `fixtureFiles` imports. */
  entryFile?: string;
  /** Explicit request for a revalidated entry-only value self-import graph. */
  requiresEntrySelfImportGraph?: boolean;
  label?: string;
  target?: "linear" | "wasi" | "standalone";
  /** (#9904) Run the program for linear memory as a native program. */
  asNative?: boolean;
  // (#2119) false ⇒ keep mapped arguments: the test is no module.
  inferModuleStrictArguments?: boolean;
  // (#6491 r3) Explicit SCRIPT goal (metadata-derived, see `isScriptGoal`).
  scriptGoal?: boolean;
}

type QueueItem = {
  id: number;
  msg: Record<string, any>;
  preparedRequest: NonNullable<ReturnType<typeof capturePreparedJobRequest>>;
  preparedFrontendExpectation: ReturnType<typeof capturePreparedFrontendJobExpectation>;
  /** Timeout ceiling in ms — applied from dispatch time, not enqueue time (#1227). */
  timeoutMs: number;
  label?: string;
  /** Number of times an unexpectedly-dead worker has retried this job. */
  workerCrashRetries?: number;
  compilerAttempts?: number;
  /** The process that ran the job last. */
  proc?: ChildProcess;
  /** (#9668) The same program on another target, which starts behind this job, in its process while that lives. */
  next?: QueueItem;
  resolve: (r: any) => void;
};

const MAX_WORKER_CRASH_RETRIES = 1;

/** Room for the short-lived objects of a compile: V8's 16 MB make it copy them again and again (#9453). */
const WORKER_SEMI_SPACE_MB = 128;

export class CompilerPool {
  /** A worker that a lifecycle test supplies compiles nothing, so its answers carry no report. */
  readonly #validatesReports: boolean;
  private forks: ForkState[] = [];
  private pending = new Map<number, PendingJob>();
  private queue: QueueItem[] = [];
  private nextId = 0;
  private readyResolve: (() => void) | null = null;
  private readyCount = 0;
  private workerPath: string;
  private shuttingDown = false;
  private outstandingChildren = new Map<ChildProcess, ChildLifetime>();
  private nextChildIdentity = 0;
  private forkHandlerDetachers = new Map<ChildProcess, () => void>();
  private shutdownPromise: Promise<void> | null = null;
  private shutdownResolve: (() => void) | null = null;
  private shutdownTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private size = 4,
    workerPathOverride?: string,
  ) {
    this.workerPath = workerPathOverride ?? join(import.meta.dirname ?? __dirname, "test262-worker.mjs");
    this.#validatesReports = workerPathOverride === undefined;
    for (let i = 0; i < size; i++) {
      this.forks.push(this.createFork());
    }
  }

  private createFork(): ForkState {
    const state: ForkState = { proc: this.forkProcess(), busy: false, ready: false };
    this.attachForkHandlers(state, true);
    return state;
  }

  private forkProcess(): ChildProcess {
    const maxOldSpaceSize = process.env.TEST262_WORKER_MAX_OLD_SPACE_SIZE ?? "512";
    const workerPath = this.workerPath;
    const proc = fork(workerPath, [], {
      // (#5353) stderr is INHERITED, not piped: a fork writes only provenance or a fatal there, and a pipe without a
      // reader loses it. stdout stays piped — that is test output.
      stdio: ["pipe", "pipe", "inherit", "ipc"],
      execArgv: [
        "--expose-gc",
        `--max-old-space-size=${maxOldSpaceSize}`,
        `--min-semi-space-size=${WORKER_SEMI_SPACE_MB}`,
        `--max-semi-space-size=${WORKER_SEMI_SPACE_MB}`,
      ],
      // Test262 baselines are produced on UTC CI hosts. Pin worker time-zone
      // semantics locally as well so Date parsing/formatting verdicts do not
      // depend on the developer machine. TEST262_TZ remains an explicit
      // diagnostic override.
      // (#7354 U) The worker measures the compiler as shipped, where the Prepared self-checks are off
      // (src/shared/contracts/prepared-validation.ts): vitest.config.ts turns them on for every test in its
      // own processes, and inherited here they tripled a prelude compile against the 30 s row limit.
      env: { ...process.env, TZ: process.env.TEST262_TZ ?? "UTC", JS2WASM_VALIDATE_PREPARED: "0" },
    });
    // Own this exact generation before any job handler or signal can see it.
    const lifetime: ChildLifetime = { identity: ++this.nextChildIdentity, errors: [], signals: [] };
    this.outstandingChildren.set(proc, lifetime);
    proc.on("error", (error) => lifetime.errors.push(error));
    proc.once("exit", (code, signal) => {
      lifetime.exit = { code, signal };
    });
    proc.once("close", () => {
      this.outstandingChildren.delete(proc);
      this.finishShutdownIfClosed();
    });
    return proc;
  }

  private attachForkHandlers(state: ForkState, countInitialReady: boolean) {
    const proc = state.proc;
    const onMessage = (msg: any) => {
      if (this.shuttingDown || state.proc !== proc) return;
      if (msg.type === "ready") {
        state.ready = true;
        if (countInitialReady) this.readyCount++;
        this.dispatch();
        if (this.readyCount === this.size && this.readyResolve) {
          this.readyResolve();
        }
        return;
      }

      const active = state.active;
      if (!active || active.job.id !== msg.id) return;
      if (this.#validatesReports) msg = this.validateReport(msg, active.job, proc);
      const job = this.pending.get(msg.id);
      if (job) {
        this.pending.delete(msg.id);
        state.active = undefined;
        state.busy = false;
        job.resolve(msg);
        if (msg.recycle === true) {
          this.respawnFork(state, msg.recycleReason);
        } else {
          this.dispatch();
        }
      }
    };

    const onError = (err: Error) => this.handleForkFailure(state, proc, `error: ${err.message}`);
    const onExit = (code: number | null, signal: NodeJS.Signals | null) =>
      this.handleForkFailure(state, proc, `exit ${code ?? "null"}${signal ? ` (${signal})` : ""}`);
    proc.on("message", onMessage);
    proc.on("error", onError);
    proc.on("exit", onExit);
    const detachJobHandlers = () => {
      // Leave lifetime and external listeners intact, including late errors.
      proc.off("message", onMessage);
      proc.off("error", onError);
      proc.off("exit", onExit);
      this.forkHandlerDetachers.delete(proc);
    };
    this.forkHandlerDetachers.set(proc, detachJobHandlers);
    proc.once("close", detachJobHandlers);
  }

  /** The answer of the worker, or a compile error when its report does not belong to this job. */
  private validateReport(msg: any, job: QueueItem, proc: ChildProcess) {
    const { source } = job.msg;
    try {
      if (Object.hasOwn(msg, "preparedFrontendReport"))
        validatedPreparedResults.set(
          msg,
          Object.freeze({
            frontendPathVerified: true,
            preparedFrontendReport: validatePreparedFrontendJobResponse(
              msg,
              job.preparedRequest,
              source,
              job.id,
              proc.pid,
              job.preparedFrontendExpectation,
            ),
          }),
        );
      else {
        validatePreparedExecutionJobResponse(msg, job.preparedRequest, source, job.id, proc.pid);
        validatedPreparedResults.set(
          msg,
          Object.freeze({
            compilerPathVerified: true,
            executionCompilerPath: "ir",
            preparedExecutionReport: Object.freeze({ ...msg.preparedExecutionReport }),
          }),
        );
      }
      return msg;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      return {
        id: job.id,
        status: "compile_error",
        error: typeof msg.error === "string" && msg.error.length > 0 ? `${msg.error}; ${detail}` : detail,
        compileMs: msg.compileMs ?? 0,
        compilerPathFailureKind: msg.compilerPathFailureKind ?? "transport",
        // The worker asks for its own replacement, whether or not its report is admissible.
        ...(msg.recycle === true
          ? { recycle: true, recycleReason: typeof msg.recycleReason === "string" ? msg.recycleReason : undefined }
          : {}),
      };
    }
  }

  /** Wait for all forks to be ready */
  ready(): Promise<void> {
    if (this.readyCount === this.size) return Promise.resolve();
    return new Promise((resolve) => {
      this.readyResolve = resolve;
    });
  }

  /** Compile + execute a test — returns full TestResult. */
  runTest(source: string, opts: RunTestOptions = {}, timeoutMs = 30_000): Promise<TestResult> {
    const { job, result } = this.createTestJob(source, opts, timeoutMs);
    this.enqueue(job);
    return result;
  }

  /**
   * (#9668) `runTest` for "standalone" and for "linear", and (#9904) where `asNative`, for the latter as a native
   * program. The first job lowers its program for both targets, so the others only run it. Each has its own time limit
   * and result.
   */
  runTestBesideLinear(
    source: string,
    opts: Omit<RunTestOptions, "target" | "asNative">,
    timeoutMs: number,
    asNative: boolean,
  ) {
    const jobFor = (target: "standalone" | "linear", more?: Pick<RunTestOptions, "asNative">) =>
      this.createTestJob(source, { ...opts, ...more, target }, timeoutMs);
    const standalone = jobFor("standalone");
    const linear = jobFor("linear");
    const native = asNative ? jobFor("linear", { asNative }) : undefined;
    standalone.job.next = linear.job;
    linear.job.next = native?.job;
    standalone.job.msg.besideLinear = true;
    linear.job.msg.keepsProgram = asNative;
    for (const other of [linear, native]) if (other) other.job.msg.compiledWith = standalone.job.id;
    this.enqueue(standalone.job);
    return { standalone: standalone.result, linear: linear.result, native: native?.result };
  }

  private createTestJob(source: string, { label, ...opts }: RunTestOptions, timeoutMs: number) {
    const msg = {
      ...opts,
      source,
      target: opts.target ?? "standalone",
      wholeProgram: WHOLE_PROGRAM_REQUEST,
      isNegative: opts.isNegative ?? false,
      isRuntimeNegative: opts.isRuntimeNegative ?? false,
    };
    return this.createJob(msg, timeoutMs, label);
  }

  private enqueue(job: QueueItem) {
    this.queue.push(job);
    this.dispatch();
  }

  private createJob(msg: Record<string, any>, timeoutMs: number, label?: string) {
    let job!: QueueItem;
    const result = new Promise<TestResult>((resolve) => {
      const id = this.nextId++;
      // #1227: do NOT start the timeout timer here. We only know the user-
      // observable wall-clock budget once a fork has accepted the job —
      // otherwise queue-wait time on a saturated pool gets counted against
      // the user's timeout, producing false `compile_timeout` results for
      // tests that compile in <1 s in isolation.
      job = {
        id,
        msg,
        preparedRequest: capturePreparedJobRequest(msg)!,
        preparedFrontendExpectation: capturePreparedFrontendJobExpectation(msg),
        timeoutMs,
        label,
        resolve: (result) => {
          if (result && typeof result === "object")
            deliveredCompilerResults.set(
              result,
              Object.freeze({
                compilerAttempts: job.compilerAttempts ?? 0,
                ...(validatedPreparedResults.get(result) ?? {}),
                ...(result.compilerPathFailureKind ? { compilerPathFailureKind: result.compilerPathFailureKind } : {}),
              }),
            );
          resolve(result);
          if (job.next) this.queue.unshift(job.next);
        },
      };
    });
    return { job, result };
  }

  private dispatch() {
    if (this.shuttingDown) return;
    while (this.queue.length > 0) {
      const idle = this.forks.filter((f) => f.ready && !f.busy);
      const free = idle.find((f) => f.proc === this.queue[0]!.proc) ?? idle[0];
      if (!free) break;

      const job = this.queue.shift()!;
      job.proc = free.proc;
      if (job.next) job.next.proc = free.proc;
      free.busy = true;

      // #1227: start the timeout timer now, after the fork has accepted the
      // job. The timer measures only worker execution time — queue-wait time
      // is not counted against it. On expiry we know exactly which fork was
      // running this job (`free`), so we kill it specifically rather than
      // guessing via `forks.find(w => w.busy)`.
      const timer = setTimeout(() => {
        console.error(
          `[pool] TIMEOUT: exceeded ${job.timeoutMs / 1000}s${job.label ? ` [${job.label}]` : ""}, killing worker`,
        );
        this.pending.delete(job.id);
        job.resolve({
          status: "compile_timeout",
          error: `timeout (${job.timeoutMs / 1000}s)`,
          compileMs: job.timeoutMs,
        } satisfies TestResult);
        free.busy = false;
        free.ready = false;
        free.active = undefined;
        this.signalChild(free.proc, "SIGKILL");
        this.respawnFork(free);
      }, job.timeoutMs);

      free.active = { job, timer };

      // Wrap the resolve so the worker's response clears the timer before
      // the result is delivered. The fork's `message` handler invokes this
      // wrapper via `pending.get(msg.id).resolve(msg)` (see createFork).
      this.pending.set(job.id, {
        id: job.id,
        resolve: (r: any) => {
          clearTimeout(timer);
          job.resolve(r);
        },
      });

      job.compilerAttempts = (job.compilerAttempts ?? 0) + 1;
      free.proc.send({ id: job.id, ...job.msg });
    }
  }

  /**
   * Re-run one interrupted job on a fresh process, then surface a bounded
   * compile error if the same job kills a second worker. A dead fork used to
   * leave its pending promise unresolved; Vitest then abandoned the rest of
   * the shard and uploaded a deceptively successful partial JSONL artifact.
   */
  private handleForkFailure(state: ForkState, proc: ChildProcess, reason: string) {
    if (this.shuttingDown || state.proc !== proc) return;

    const active = state.active;
    const wasReady = state.ready;
    state.active = undefined;
    state.busy = false;
    state.ready = false;

    // Preserve the existing startup-failure behavior. A replacement that
    // cannot initialize must not create an unbounded respawn loop; there is
    // no accepted job to recover in this state.
    if (!active && !wasReady) {
      console.error(`[pool] worker failed before ready (${reason}); not respawning`);
      return;
    }

    if (active) {
      clearTimeout(active.timer);
      this.pending.delete(active.job.id);
      const retries = active.job.workerCrashRetries ?? 0;
      if (retries < MAX_WORKER_CRASH_RETRIES) {
        active.job.workerCrashRetries = retries + 1;
        // The program for linear memory may be what killed the process: the job behind this one compiles it alone.
        active.job.msg.besideLinear = undefined;
        this.queue.unshift(active.job);
        console.error(
          `[pool] worker ${reason}; retrying interrupted job on a fresh worker${active.job.label ? ` [${active.job.label}]` : ""}`,
        );
      } else {
        const error = `worker terminated unexpectedly after retry (${reason})`;
        active.job.resolve({ status: "compile_error", error, compileMs: 0 } satisfies TestResult);
      }
    } else {
      console.error(`[pool] idle worker ${reason}; spawning replacement`);
    }

    this.respawnFork(state, reason);
  }

  /** Respawn a dead/stuck fork — OS reclaims all memory from the old process */
  private respawnFork(state: ForkState, reason?: string) {
    if (this.shuttingDown) return;
    const oldProc = state.proc;
    // Retire job handlers before kill can synchronously emit an error.
    this.forkHandlerDetachers.get(oldProc)?.();
    if (!oldProc.killed) {
      this.signalChild(oldProc, "SIGTERM");
    }
    if (reason) {
      console.error(`[pool] recycling worker: ${reason}`);
    }
    state.busy = false;
    state.ready = false;
    state.active = undefined;
    state.proc = this.forkProcess();
    this.attachForkHandlers(state, false);
  }

  private signalChild(proc: ChildProcess, signal: NodeJS.Signals, retainFailure = false) {
    const request: ChildLifetime["signals"][number] = { signal };
    const lifetime = this.outstandingChildren.get(proc);
    lifetime?.signals.push(request);
    try {
      request.sent = proc.kill(signal);
    } catch (error) {
      request.error = error;
      lifetime?.errors.push(error);
      if (!retainFailure) throw error;
    }
  }

  private finishShutdownIfClosed() {
    if (this.outstandingChildren.size !== 0 || !this.shutdownResolve) return;
    if (this.shutdownTimer !== null) clearTimeout(this.shutdownTimer);
    this.shutdownTimer = null;
    const resolve = this.shutdownResolve;
    this.shutdownResolve = null;
    resolve();
  }

  /** Await actual close of active AND retired generations; legacy ignored calls remain handled. */
  shutdown(timeoutMs = 5_000): Promise<void> {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.shuttingDown = true;
    const startedAt = Date.now();
    this.shutdownPromise = new Promise<void>((resolve, reject) => {
      if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 5_000) {
        reject(new RangeError("CompilerPool shutdown timeout must be finite, positive and at most 5000ms"));
        return;
      }
      this.shutdownResolve = resolve;
      if (this.outstandingChildren.size === 0) {
        this.finishShutdownIfClosed();
        return;
      }
      this.shutdownTimer = setTimeout(
        () => {
          this.shutdownResolve = null;
          this.shutdownTimer = null;
          const outstandingChildren = [...this.outstandingChildren].map(([proc, lifetime]) => ({
            identity: lifetime.identity,
            pid: proc.pid,
            killed: proc.killed,
            exitCode: proc.exitCode,
            signalCode: proc.signalCode,
            exit: lifetime.exit,
            closeObserved: false,
            signals: [...lifetime.signals],
            errors: [...lifetime.errors],
          }));
          reject(
            Object.assign(new Error(`CompilerPool shutdown timed out after ${timeoutMs}ms awaiting child close`), {
              name: "CompilerPoolShutdownTimeoutError",
              outstandingChildren,
            }),
          );
        },
        Math.max(0, timeoutMs - (Date.now() - startedAt)),
      );
    });
    // Observe rejection synchronously for old void callers; awaited callers receive the ORIGINAL promise.
    void this.shutdownPromise.catch((error) => {
      try {
        console.error(`[pool] shutdown failed: ${String(error)}`);
      } catch {}
    });
    for (const [proc, lifetime] of this.outstandingChildren) {
      if (this.outstandingChildren.has(proc) && !proc.killed && !lifetime.signals.some((request) => request.sent)) {
        this.signalChild(proc, "SIGTERM", true);
      }
    }
    return this.shutdownPromise;
  }
}
