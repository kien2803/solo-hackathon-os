import type { LLMProvider, LLMResponse, LlmPriority } from './types.js';

// QueuedProvider — a single-lane priority queue in front of the real
// provider. On a local model (Ollama on one laptop) inference serializes
// at the engine anyway: ten "concurrent" agent calls really queue inside
// the server in arrival order. Making the queue OURS changes nothing
// about throughput but changes WHO waits — a founder-facing request
// (chat answer, reporter reply) preempts queued background work
// (discussion rounds) instead of sitting behind six agent messages.
//
// Priorities: interactive > normal > background; FIFO within a level.
// Wrapped around MutableProvider, so a Settings swap still takes effect
// on the next dequeued request.

const ORDER: Record<LlmPriority, number> = {
  interactive: 0,
  normal: 1,
  background: 2,
};

interface QueuedCall {
  input: Parameters<LLMProvider['generate']>[0];
  resolve: (r: LLMResponse) => void;
  reject: (e: unknown) => void;
  seq: number;
}

export class QueuedProvider implements LLMProvider {
  private queue: QueuedCall[] = [];
  private inFlight = false;
  private seq = 0;

  constructor(private inner: LLMProvider) {}

  get name(): string { return this.inner.name; }
  get isDemo(): boolean { return this.inner.isDemo; }
  get model(): string | null { return this.inner.model; }

  /** Diagnostics: how many calls are waiting right now. */
  pending(): number { return this.queue.length; }

  generate(input: Parameters<LLMProvider['generate']>[0]): Promise<LLMResponse> {
    return new Promise<LLMResponse>((resolve, reject) => {
      this.queue.push({ input, resolve, reject, seq: this.seq++ });
      this.drain();
    });
  }

  private drain(): void {
    if (this.inFlight) return;
    // Highest priority first (lowest ORDER value), FIFO within a level.
    let best = 0;
    for (let i = 1; i < this.queue.length; i++) {
      const a = this.queue[i], b = this.queue[best];
      const pa = ORDER[a.input.priority ?? 'normal'];
      const pb = ORDER[b.input.priority ?? 'normal'];
      if (pa < pb || (pa === pb && a.seq < b.seq)) best = i;
    }
    const call = this.queue.splice(best, 1)[0];
    if (!call) return;
    this.inFlight = true;
    this.inner.generate(call.input)
      .then(call.resolve, call.reject)
      .finally(() => {
        this.inFlight = false;
        this.drain();
      });
  }
}
