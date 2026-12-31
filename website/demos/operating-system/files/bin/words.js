// Counts what it is given: cat home/notes.txt | words
export function main(args, input) {
  const words = input.split(/\s+/).filter((word) => word !== "");
  const longest = words.reduce((best, word) => (word.length > best.length ? word : best), "");
  return `${input.split("\n").length - 1} lines, ${words.length} words, the longest is "${longest}"\n`;
}
