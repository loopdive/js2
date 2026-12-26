// Checks an invoice without a model: the IBAN (check digits by ISO 13616, and that there is one only), date and total.
function isIban(iban) {
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(iban)) return false;
  let rest = 0;
  for (const sign of iban.slice(4) + iban.slice(0, 4)) {
    const digits = String(parseInt(sign, 36));
    for (const digit of digits) rest = (rest * 10 + Number(digit)) % 97;
  }
  return rest === 1;
}

export function handle({ value }) {
  const problems = [];
  if (!isIban(value.iban)) problems.push("The IBAN's check digits are wrong.");
  // A model that follows a line in the document can only pick another account that stands there too.
  if (value.ibans > 1) problems.push("The document names more than one IBAN.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value.date)) problems.push("The date is not readable.");
  if (!(value.total > 0)) problems.push("The total is not a positive amount.");
  return { value: { ...value, problems, status: problems.length === 0 ? "ready" : "review" } };
}
