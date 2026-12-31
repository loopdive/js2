/** The last four digits of a card, for a receipt. */
export function label(card) {
  const digits = card.replaceAll(" ", "");
  return "•••• " + digits.slice(-4);
}
