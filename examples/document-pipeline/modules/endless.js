// A module that never comes back.
export function handle({ value }) {
  while (value.text !== "") value.pages = (value.pages ?? 0) + 1;
  return { value };
}
