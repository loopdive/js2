/**
 * The names of a run's files begin with its target. (#8896) `-ir` tells them from the files of the old compiler, which
 * the baselines repository still holds.
 */
export const test262ResultPrefix = (target = "standalone") => `test262-${target}-ir`;
