import { runCommand } from "../../shared/system.js";

// Give only this run the selected sample inputs. No browser storage survives a run.
export function probe(module, { env, read, write, input }) {
  const result = runCommand(module, {
    env: env ? { DEMO_KEY: "demo-42" } : {},
    files: read ? { "input.txt": new TextEncoder().encode(input) } : {},
    readOnly: !write,
  });
  const decode = (bytes) => new TextDecoder().decode(bytes);
  const stdout = decode(result.output);
  if (result.code !== 0) throw new Error(stdout || `The program exited with code ${result.code}`);
  const file = result.files["output.txt"];
  return { stdout, written: file ? decode(file) : null };
}
