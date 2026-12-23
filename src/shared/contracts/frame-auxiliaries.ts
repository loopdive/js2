// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** The externref type of every frame signature, IR, backend and runtime alike. */
export const ext = { kind: "externref" } as const;
const i32 = { kind: "i32" } as const;

/** The resume modes, a generator resume's second parameter: §27.5.3.3-4 GeneratorResume and GeneratorResumeAbrupt. */
export const RESUME_MODE = { next: 0, return: 1, throw: 2 } as const;

/**
 * How a generator resume completed, its second result: it yielded a value, it completed the generator, (#8139) a
 * `yield*` yielded its inner iterator's result object, which the generator's `next` answers as it is, or (#8386) an
 * `await` of an async generator waits for the value.
 */
export const STEP_COMPLETION = { yielded: 0, completed: 1, delegated: 2, awaited: 3 } as const;
/** What a suspension that is no plain `yield` is marked as, by the completion its step reports. */
export type SuspensionMark = Exclude<keyof typeof STEP_COMPLETION, "yielded" | "completed">;

/**
 * The support functions of a resumable frame, per plan kind, in declaration and reservation order, with their wasm
 * signatures. `"frame"` stands for the frame's own ref. The IR frame planner, the backend frame reservation, the
 * native frame binding and the program consumer all read this one table.
 */
export const FRAME_AUXILIARIES = {
  "async-function": [
    { key: "resume", role: "resume", params: ["frame"], results: [] },
    { key: "fulfillStep", role: "fulfill", params: [ext, ext], results: [ext] },
    { key: "rejectStep", role: "reject", params: [ext, ext], results: [ext] },
  ],
  generator: [
    { key: "resume", role: "resume", params: ["frame", i32, ext], results: [ext, i32] },
    // (#8038) The resume over an untyped frame, which a generator object holds (`realm-generator-bodies.ts`).
    { key: "step", role: "step", params: [{ kind: "anyref" }, i32, ext], results: [ext, i32] },
  ],
} as const;
