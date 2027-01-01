import { add } from './math.js';
import format from './format.ts';
import * as math from './math.js';

export function main(): string {
  const result = add(1, 2);
  math.compute([result]);
  return format(result);
}

main();
