// Vite resolves these Node imports when bundling the compiler for browsers.
function unavailable(name) {
  return () => {
    throw new Error(`${name}() is not available in browser builds`);
  };
}

export const createHash = unavailable("createHash");
export const execFile = unavailable("execFile");
export const execFileSync = unavailable("execFileSync");
export const spawnSync = unavailable("spawnSync");
export const availableParallelism = unavailable("availableParallelism");
export function tmpdir() {
  return "/tmp";
}
export default { createHash, execFile, execFileSync, spawnSync, availableParallelism, tmpdir };
