# Throwaway prototype of #8374

Not for merging. It keeps the experiment reproducible. Results and the production plan are in
`plan/issues/8374-temporal-library-prebuilt-image.md` (branch `claude/ir-8374-image-spike`).

## Setup

1. Check out the base and apply one patch. Each hook in it is marked `PROTOTYPE #8374`.

   | Patch | Base | State |
   | --- | --- | --- |
   | `prototype-src.patch` | main 999d893268 | Seven PlainTime files pass linked. Contains PRs 8398, 8430 and #8337 at f02798f881. |
   | `prototype-on-three-prs.patch` | b9aad76f32 (PR 8484), then merge 4573084712 (PR 8478) and 52d357d6d2 (PR 8518) | Needed for `temporalHelpers.js`. See the plan for its state. |

2. Copy `scripts/*` to `.tmp/f2/`, `programs/*.js` and `consumers.json` to `.tmp/f2/` and `.tmp/f2/r/`, `list.txt` and
   `temporal-mini.js` to `.tmp/mini/`. Create `.tmp/bundles/` and `.tmp/f2/m/`.
3. Move `build2.sh` to `.tmp/`. `bash .tmp/build2.sh p` bundles the compiler into `.tmp/bundles/p.mjs`. Some scripts always
   load `p.mjs`; the others take the bundle's name from the environment variable `B`.
4. The Prepared path refuses BigInt literals so far. `programs/harness/temporalHelpers.bigint-calls.js` is the harness file with
   `7n` written as `BigInt("7")`. Copied to `.tmp/harness/temporalHelpers.js`, `proof.mjs` takes it. For cost only, not for a
   verdict.

## Commands

Run all of them with `node --stack-size=8000 --max-old-space-size=7000`.

- `B=p .tmp/f2/proof.mjs build <library.js> <image> <file...>`: collects the operations of the files, builds the image.
- `B=p OUT=<dir> .tmp/f2/proof.mjs run <image> <file...>`: compiles each file as a consumer, links it, runs it, and runs it again
  with a trap at its end. A file counts as passed only with `ok` and `reached its end: true`. `V=1` prints stacks.
- `.tmp/f2/parts.mjs <x.parts.wasm>`: start time and memory by part. Different files need different basenames.
- `.tmp/f2/front.mjs <file>`: the same file with the library in front.
- `.tmp/f2/src12.mjs prelude:temporalHelpers.js`: compiles harness files alone, from source, without an image.
- `.tmp/f2/arscan.mjs`: parameter and argument counts over the Temporal files.
