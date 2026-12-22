import { describe, expect, it } from 'vitest';
import { QueuedProvider } from './queued.js';
import type { LLMProvider, LLMResponse } from './types.js';

// QueuedProvider unit tests — the queue exists so a founder-facing call
// never waits behind a pile of background agent messages on a local
// model that can only run one completion at a time.

function fakeProvider(gate: Promise<void> | null = null) {
  const order: string[] = [];
  const provider: LLMProvider = {
    name: 'fake',
    isDemo: false,
    model: 'fake',
    async generate(input) {
      const tag = (input.messages[0]?.content ?? '?') as string;
      if (gate) await gate;
      order.push(tag);
      return { content: tag, toolCalls: [] } satisfies LLMResponse;
    },
  };
  return { provider: new QueuedProvider(provider), order };
}

describe('QueuedProvider', () => {
  it('runs a single call straight through', async () => {
    const { provider, order } = fakeProvider();
    const r = await provider.generate({ messages: [{ role: 'user', content: 'a' }] });
    expect(r.content).toBe('a');
    expect(order).toEqual(['a']);
  });

  it('interactive calls preempt queued background calls', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const { provider, order } = fakeProvider(gate);

    // First call occupies the lane.
    const first = provider.generate({ messages: [{ role: 'user', content: 'in-flight' }] });
    // While it's in flight, background + interactive arrive.
    const bg1 = provider.generate({ messages: [{ role: 'user', content: 'bg-1' }], priority: 'background' });
    const bg2 = provider.generate({ messages: [{ role: 'user', content: 'bg-2' }], priority: 'background' });
    const hi = provider.generate({ messages: [{ role: 'user', content: 'founder' }], priority: 'interactive' });
    release();

    await Promise.all([first, bg1, bg2, hi]);
    // Founder jumped the two queued background calls; FIFO within level.
    expect(order).toEqual(['in-flight', 'founder', 'bg-1', 'bg-2']);
  });

  it('defaults to normal priority, FIFO within a level', async () => {
    let release!: () => void;
    const gate = new Promise<void>(r => { release = r; });
    const { provider, order } = fakeProvider(gate);

    const first = provider.generate({ messages: [{ role: 'user', content: 'in-flight' }] });
    const a = provider.generate({ messages: [{ role: 'user', content: 'n-1' }] });
    const b = provider.generate({ messages: [{ role: 'user', content: 'n-2' }] });
    const bg = provider.generate({ messages: [{ role: 'user', content: 'bg' }], priority: 'background' });
    expect(provider.pending()).toBe(3);
    release();

    await Promise.all([first, a, b, bg]);
    expect(order).toEqual(['in-flight', 'n-1', 'n-2', 'bg']);
    expect(provider.pending()).toBe(0);
  });
});
