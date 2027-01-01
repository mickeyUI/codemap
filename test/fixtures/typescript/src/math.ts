export function add(left: number, right: number): number {
  return left + right;
}

export async function compute(values: number[]): Promise<number> {
  let total = 0;
  for (const value of values) {
    if (value < 0) {
      return total;
    }
    try {
      total = await Promise.resolve(add(total, value));
    } catch {
      return total;
    }
  }
  return total;
}
