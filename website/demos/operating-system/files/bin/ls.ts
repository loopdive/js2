// The files on this computer: ls, or ls home
import { list } from "system";

export function main(args: string[]): string {
  const folder = args[0] ?? "";
  return (
    list()
      .filter((path: string) => path.startsWith(folder))
      .join("\n") + "\n"
  );
}
