import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ParserEngine } from '../src/parser/engine';
import { RepositoryModel } from '../src/model';

describe('public fixture snapshots', () => {
  it('keeps source text and content hashes out of the webview model', async () => {
    for (const name of ['typescript', 'react']) {
      const model = new RepositoryModel(new ParserEngine(path.resolve(__dirname, '../parser-wasm')));
      const snapshot = await model.scan([path.resolve(__dirname, `fixtures/${name}`)]);
      expect(snapshot.functions.length).toBeGreaterThan(0);
      expect(snapshot.functions.every((fn) => !('source' in fn) && !('contentHash' in fn))).toBe(true);
      expect(snapshot.callSites.every((call) => call.status === 'resolved' || call.status === 'unknown')).toBe(true);
      expect(snapshot.edges.filter((edge) => edge.unknown).every((edge) => edge.dashed)).toBe(true);
    }
  });
});
