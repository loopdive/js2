// Proposes where to file a checked invoice. It proposes only: moving the file is up to the host.

/** The words of `text` without signs that mean something in a path. */
const nameOf = (text) => text.replace(/[^\p{L}\p{N}-]+/gu, " ").trim();

export function handle({ value }) {
  const folder = value.status === "ready" ? `Invoices/${value.date.slice(0, 4)}` : "Review";
  const name = [value.date, value.sender, value.number].map(nameOf).join(" - ");
  return { value: { ...value, target: `${folder}/${name}.txt` } };
}
