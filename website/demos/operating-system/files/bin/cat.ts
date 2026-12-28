// The text of files: cat home/notes.txt
import { read } from "system";

export function main(args: string[], input: string): string {
  return args.length === 0 ? input : args.map((path) => read(path)).join("");
}
