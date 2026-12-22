# Throwaway prototype of #8374

Not for merging. It keeps the experiment reproducible. Results and the production plan are in
`plan/issues/8374-temporal-library-prebuilt-image.md` (branch `claude/ir-8374-image-spike`).

## Setup

1. Check out the base and apply one patch. Each hook in it is marked `PROTOTYPE #8374`.

   | Patch | Base | State |
   | --- | --- | --- |
   | `prototype-src.patch` | main 999d893268 | 40 of 41 PlainTime files pass linked, as from source. Contains PRs 8398, 8430 and #8337 at f02798f881. |
   | `prototype-on-three-prs.patch` | b9aad76f32 (PR 8484), then merge 4573084712 (PR 8478) and 52d357d6d2 (PR 8518) | Needed for `temporalHelpers.js`. 11 of 12 files pass linked. `BigInt` literals are written as calls. |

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

## The runs of 2026-12-22, evening

`build54.sh` builds the image for the 54 sampled files, `neg.py <list> <dir>` writes copies with the last assertion made wrong,
`fromsrc.sh` compiles the same files from source. `buildh.sh` and `runh.sh` do the first two for the image that holds the harness.

- `HARNESS=a.js,b.js` puts harness files into the image. Building and running need the same value.
- `OWNOPS=1` lets the consumer build an operation the image lacks and appends it. `programs/ext/` are the programs for that.
- `TRAPTHROW=1` turns throws into traps, to see where one comes from.
- Reading an image: `fn.mjs <image> <regex> [chars]` prints bodies, `calls.mjs <image> <fn...>` callees, `own.mjs` globals, `wr.mjs`
  the closure wrappers, `inst.mjs` who installs the built-in caller, `site.mjs <image> <fn> <site>` what stands before an abort.
- Compiling the helper from source takes up to 5 GB. Do not run more than two at once on 16 GB, and no image build beside them.

## The complete library (2026-12-22, late evening)

- `lib.js`: `linkedTemporalLibrary()` of `claude/ir-8594-temporal-merged` at 8c0ccaf234. `programs/list103.txt`: every 45th file.
- Library image: tree of `prototype-src.patch`. Harness image: tree of `prototype-on-three-prs.patch`, `HARNESS=assert.js,sta.js,temporalHelpers.js`.
- `mem.py <command>` prints peak memory and CPU, `sum.py <log prefix> 00 01 02` the passes and first reasons, `frontl.mjs` is
  `front.mjs` with the library from `.tmp/full/lib.js` (`L=<file>` for another).
- Runs with `OWNOPS=1`. In the harness tree, operations a consumer appends itself abort in cases the image's own cover: put the
  operations of all files into the image there.
