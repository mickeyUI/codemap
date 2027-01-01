import { createHash } from 'node:crypto';

const SECRET_PATH = /(^|\/)(?:\.env(?:\.|$)|id_rsa|id_ed25519|credentials?(?:\.|$)|secrets?(?:\.|$))/i;
// Conservative matching is intentional: when in doubt, keep the request local.
const SECRET_CONTENT = /(?:api[_-]?key|secret|password|passwd|token|private[_-]?key)\s*[:=]\s*['"]?[A-Za-z0-9_\-./+]{8,}/i;
const PRIVATE_KEY = /BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY/i;

export function assertAiSafe(filePath: string, content: string): void {
  const normalized = filePath.replace(/\\/g, '/');
  const secretPath = SECRET_PATH.test(normalized) || /(^|\/)\.env(?:\.|$)/i.test(normalized);
  if (secretPath || PRIVATE_KEY.test(content) || SECRET_CONTENT.test(content)) {
    const reason = secretPath ? 'the path is secret-like' : 'the content contains a possible secret';
    throw new Error(`CodeMap refused an AI request because ${reason}. Use the offline description instead.`);
  }
}

export function hashContent(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
