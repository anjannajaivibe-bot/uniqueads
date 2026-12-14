// Inputs are stored to two decimal places. Round each line once, half up.
function hundredths(value: number) {
  if (!Number.isFinite(value) || value < 0) return BigInt(0);
  return BigInt(Math.round(value * 100));
}

export function lineAmount(quantity: number, rate: number) {
  return Number((hundredths(quantity) * hundredths(rate) + BigInt(50)) / BigInt(100)) / 100;
}

export function documentTotals(
  items: { quantity: number; rate: number }[], discount: number, mode: string
) {
  const subtotal = items.reduce((sum, item) =>
    sum + Math.round(lineAmount(item.quantity, item.rate) * 100), 0) / 100;
  const safeDiscount = Math.min(Number(hundredths(discount)) / 100, subtotal);
  const taxable = Math.round((subtotal - safeDiscount) * 100) / 100;
  const cgst = mode === "intra_18" ? lineAmount(taxable, 0.09) : 0;
  const sgst = cgst;
  const igst = mode === "inter_18" ? lineAmount(taxable, 0.18) : 0;
  const total = Math.round((taxable + cgst + sgst + igst) * 100) / 100;
  return { subtotal, safeDiscount, taxable, cgst, sgst, igst, total };
}
