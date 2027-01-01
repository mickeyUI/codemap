import type { AiStatus } from './ai/service';
import type { ProjectSnapshot } from './types';

export type ExtensionMessage =
  | { type: 'snapshot'; snapshot: ProjectSnapshot }
  | { type: 'progress'; current: number; total: number; file: string }
  | { type: 'notice'; message: string }
  | { type: 'error'; message: string }
  | { type: 'cursor'; functionId: string | null }
  | { type: 'entry'; functionId: string | null }
  | { type: 'aiStatus'; status: AiStatus }
  | { type: 'aiDescription'; functionId: string; text: string; source: 'ai' | 'offline'; label: string }
  | { type: 'aiSummary'; text: string; source: 'ai' | 'basic'; label: string }
  | { type: 'aiError'; message: string };

export type WebviewMessage =
  | { type: 'ready' }
  | { type: 'jump'; functionId: string }
  | { type: 'setEntry'; functionId: string | null }
  | { type: 'refresh' }
  | { type: 'describe'; functionId: string }
  | { type: 'summarize' }
  | { type: 'resolve'; callId: string }
  | { type: 'reviewAiSuggestion'; callId: string; accepted: boolean }
  | { type: 'configureAI' }
  | { type: 'clearAI' };
