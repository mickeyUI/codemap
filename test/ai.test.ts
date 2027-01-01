import { describe, expect, it, vi } from 'vitest';
import { AiRequestError, AiService, AiUnavailableError, type AiSettings } from '../src/ai/service';
import { assertAiSafe } from '../src/ai/safety';
import type { FunctionNode } from '../src/types';

function functionNode(source = 'export function hello() { return "world"; }'): FunctionNode {
  return {
    id: 'src/a.ts::hello::1:1', file: 'src/a.ts', absolutePath: '/repo/src/a.ts', root: '/repo',
    language: 'typescript', name: 'hello', qualifiedName: 'hello', kind: 'function',
    startLine: 1, startColumn: 1, endLine: 1, endColumn: 50,
    signature: 'function hello()', description: 'function hello()', descriptionSource: 'signature',
    isAsync: false, isExported: true, isDefaultExport: false, isComponent: false,
    source, contentHash: 'hash', controlFlow: []
  };
}

function settings(overrides: Partial<AiSettings> = {}): AiSettings {
  return {
    provider: 'groq', geminiModel: 'gemini-3.8-flash', groqModel: 'openai/gpt-oss-20b',
    ollamaModel: 'llama3.2', ollamaUrl: 'http://127.0.0.1:11434', consentGranted: true,
    ...overrides
  };
}

describe('optional AI service', () => {
  it('uses one provider interface and caches by content hash', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ choices: [{ message: { content: 'A friendly greeting.' } }] }), { status: 200 }));
    const service = new AiService(() => settings({ fetchImpl: fetcher as typeof fetch }), async () => 'secret-key', async () => true);
    const fn = functionNode();
    await expect(service.describe(fn)).resolves.toBe('A friendly greeting.');
    await expect(service.describe(fn)).resolves.toBe('A friendly greeting.');
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [, init] = fetcher.mock.calls[0];
    expect(JSON.parse(String(init?.body)).model).toBe('openai/gpt-oss-20b');
    expect((await service.status()).cacheSize).toBe(1);
    expect((await service.status()).keyConfigured).toBe(true);
  });

  it('asks for cloud consent before the first request', async () => {
    const fetcher = vi.fn(async () => new Response('{}', { status: 200 }));
    const consent = vi.fn(async () => false);
    const service = new AiService(() => settings({ consentGranted: false, fetchImpl: fetcher as typeof fetch }), async () => 'key', consent);
    await expect(service.describe(functionNode())).rejects.toBeInstanceOf(AiUnavailableError);
    expect(consent).toHaveBeenCalledWith('groq');
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('turns provider offline errors into local errors', async () => {
    const fetcher = vi.fn(async () => { throw new Error('offline'); });
    const service = new AiService(() => settings({ fetchImpl: fetcher as typeof fetch }), async () => 'key', async () => true);
    await expect(service.describe(functionNode())).rejects.toBeInstanceOf(AiRequestError);
  });

  it('refuses secret paths and secret-like source before transport', async () => {
    expect(() => assertAiSafe('/repo/.env', 'API_KEY=12345678')).toThrow(/refused/);
    expect(() => assertAiSafe('/repo/src/a.ts', 'const API_KEY = "12345678";')).toThrow(/refused/);
    const fetcher = vi.fn();
    const service = new AiService(() => settings({ fetchImpl: fetcher as typeof fetch }), async () => 'key', async () => true);
    await expect(service.describe(functionNode('const API_KEY = "12345678";'))).rejects.toThrow(/refused/);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('supports local Ollama without cloud consent', async () => {
    const fetcher = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ response: 'Local explanation.' }), { status: 200 }));
    const consent = vi.fn();
    const service = new AiService(() => settings({ provider: 'ollama', consentGranted: false, fetchImpl: fetcher as typeof fetch }), async () => undefined, consent);
    await expect(service.describe(functionNode())).resolves.toBe('Local explanation.');
    expect(consent).not.toHaveBeenCalled();
    expect(String(fetcher.mock.calls[0][0])).toContain('127.0.0.1:11434');
  });
});
