// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the test262 worker of the npm package takes from the compiler (scripts/test262-worker.mjs). */
export { decodeLibrary } from "../compiler/program-library.js";
export { wholeIntlLibraryText } from "../compiler/intl-library.js";
export { setPreparedValidation } from "../shared/contracts/prepared-validation.js";
export {
  compile,
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedAbortSites,
  requiredPreparedFrontendFailure,
} from "./test262-prepared-entry.js";
export { instantiatePreparedArtifact, preparedRuntimeExecutionJobObservation } from "./test262-prepared-runtime.js";
