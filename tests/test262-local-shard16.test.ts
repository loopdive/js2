/** Test262 LOCAL shard 16/16 — weighted historical-runtime distribution. Used by
 *  scripts/run-test262-vitest.sh for fast local runs. CI uses
 *  test262-chunk-dynamic.test.ts instead.
 */
import { runTest262Chunk } from "./test262-shared.js";
runTest262Chunk(15, 16);
