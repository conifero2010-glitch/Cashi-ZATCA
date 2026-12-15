import { allocateMinorUnits } from "./allocation";

export function invoiceAmounts(total: number, grossLines: number[], rates: number[]) {
  const netLines = allocateMinorUnits(total, grossLines);
  const groups = new Map<number, number[]>();
  rates.forEach((rate, index) => {
    const existing = groups.get(rate);
    if (existing) existing.push(index);
    else groups.set(rate, [index]);
  });
  const taxLines = grossLines.map(() => 0);
  for (const [rate, indices] of groups) {
    const weights = indices.map(index => netLines[index]);
    const gross = weights.reduce((sum, minor) => sum + minor, 0);
    const tax = gross - Math.round(gross / (1 + rate / 100));
    allocateMinorUnits(tax, weights).forEach((minor, i) => { taxLines[indices[i]] = minor; });
  }
  return { netLines, taxLines, tax: taxLines.reduce((sum, minor) => sum + minor, 0) };
}
