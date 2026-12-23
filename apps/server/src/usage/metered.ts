// Metered LLM call — Phase 8. Every provider call goes through this one
// path so that budget enforcement and ledger recording can never be
// forgotten at a call site:
//
//   1. BudgetGuard.checkLlmSpend (actuals + held reservations + estimate)
//   2. UsageLedger.reserve — holds the estimated headroom while in flight
//   3. provider.generate
//   4. UsageLedger.reconcile — reservation dropped + actual row appended
//      atomically; on provider error the reservation is released instead.
//
// Demo-provider usage is labelled 'estimated'; a provider that reports no
// usage is 'unavailable' — never mistaken for consumption.
import type {
  ChatMessage,
  LLMProvider,
  LLMResponse,
  LlmPriority,
  ToolDefinition,
} from '../runtime/providers/types.js';
import type { UsageLedger } from './ledger.js';
import type { BudgetGuard } from './budget-guard.js';
import { DomainError } from '../domain/errors.js';

export interface MeteredScope {
  projectId: string;
  agentId?: string | null;
  taskId?: string | null;
  conversationId?: string | null;
}

/** Rough in-flight estimate: ~4 chars/token input + completion headroom. */
function estimateTokens(messages: ChatMessage[]): number {
  const chars = messages.reduce((n, m) => n + (m.content?.length ?? 0), 0);
  return Math.ceil(chars / 4) + 1_024;
}

export async function meteredGenerate(
  deps: {
    provider: LLMProvider;
    usage?: UsageLedger;
    budget?: BudgetGuard;
  },
  scope: MeteredScope,
  request: {
    messages: ChatMessage[]; tools?: ToolDefinition[]; temperature?: number;
    maxTokens?: number; priority?: LlmPriority;
  },
): Promise<LLMResponse> {
  const est = estimateTokens(request.messages);
  deps.budget?.checkLlmSpend({
    projectId: scope.projectId,
    agentId: scope.agentId,
    taskId: scope.taskId,
    upcomingTokens: est,
  });
  const reservation = deps.usage?.reserve({
    projectId: scope.projectId,
    agentId: scope.agentId,
    taskId: scope.taskId,
    kind: 'llm_tokens',
    tokens: est,
  });
  let resp: LLMResponse;
  try {
    resp = await deps.provider.generate({
      messages: request.messages,
      tools: request.tools ?? [],
      temperature: request.temperature,
      maxTokens: request.maxTokens,
      priority: request.priority,
    });
  } catch (e) {
    if (reservation) deps.usage?.release(reservation);
    // Provider errors can embed upstream request/account details and are
    // meaningless to users ("fetch failed"). Generic message outward, raw
    // error to the server log — the same contract engine.ts uses.
    if (e instanceof DomainError) throw e;
    console.error('[llm] provider request failed:', e);
    throw new DomainError(
      'LLM_PROVIDER_FAILED',
      'LLM provider request failed — check the provider connection in Settings; see the server log for details.',
      503,
    );
  }
  const usageRow = {
    projectId: scope.projectId,
    agentId: scope.agentId ?? null,
    conversationId: scope.conversationId ?? null,
    taskId: scope.taskId ?? null,
    provider: deps.provider.name,
    model: deps.provider.model,
    kind: 'llm_tokens' as const,
    inputTokens: resp.usage?.promptTokens ?? null,
    outputTokens: resp.usage?.completionTokens ?? null,
    metricSource: (resp.usage
      ? (deps.provider.isDemo ? 'estimated' : 'actual')
      : 'unavailable') as 'actual' | 'estimated' | 'unavailable',
  };
  if (reservation) {
    deps.usage?.reconcile(reservation, usageRow);
  } else {
    deps.usage?.record(usageRow);
  }
  return resp;
}
