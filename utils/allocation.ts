export function allocateMinorUnits(total: number, weights: number[]): number[] {
  if (!total) return weights.map(() => 0);
  const denominator = weights.reduce((sum, weight) => sum + BigInt(weight), 0n);
  if (denominator <= 0n) throw new Error("Cannot allocate without positive weights");
  const apportioned = weights.map((weight, index) => {
    const numerator = BigInt(total) * BigInt(weight);
    return { index, amount: Number(numerator / denominator), remainder: numerator % denominator };
  });
  let remaining = total - apportioned.reduce((sum, line) => sum + line.amount, 0);
  const sorted = [...apportioned].sort((a, b) => a.remainder > b.remainder ? -1 : a.remainder < b.remainder ? 1 : a.index - b.index);
  for (const line of sorted) {
    if (!remaining) break;
    line.amount++;
    remaining--;
  }
  return apportioned.map(line => line.amount);
}

export function unitShare(amount: number, units: number, totalUnits: number): number {
  return Number((BigInt(amount) * BigInt(units)) / BigInt(totalUnits));
}
