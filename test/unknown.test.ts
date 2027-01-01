import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ParserEngine } from '../src/parser/engine';
import { RepositoryModel } from '../src/model';

describe('unknown call handling', () => {
  it('keeps dynamic and receiver calls explicitly unknown with dashed edges', async () => {
    const root = path.resolve(__dirname, 'fixtures/typescript');
    const model = new RepositoryModel(new ParserEngine(path.resolve(__dirname, '../parser-wasm')));
    const snapshot = await model.scan([root]);
    const receiverCall = snapshot.callSites.find((call) => call.raw === 'receiver.run');
    const callbackCall = snapshot.callSites.find((call) => call.raw === 'run' && call.file.endsWith('dynamic.ts'));
    expect(receiverCall?.status).toBe('unknown');
    expect(receiverCall?.reason).toBeTruthy();
    expect(callbackCall?.status).toBe('unknown');
    expect(snapshot.edges.filter((edge) => edge.unknown).every((edge) => edge.dashed)).toBe(true);
    expect(snapshot.edges.some((edge) => edge.unknown && edge.label === '? receiver.run')).toBe(true);
  });
});
