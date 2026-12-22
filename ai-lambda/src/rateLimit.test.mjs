import { describe, it, expect, vi } from 'vitest';
import { checkRateLimit, WINDOW_SECONDS, MAX_REQUESTS_PER_WINDOW } from './rateLimit.mjs';

// The Cloudflare version read a KV key and then wrote it back, and said so:
// "reads then writes without atomicity, so concurrent requests landing in the
// same window can slightly overcount past the limit."
//
// On Lambda that gap matters more. Concurrent invocations are separate
// execution environments, so there is no in-process coordination at all, and
// every request past the limit spends real money on Bedrock tokens. DynamoDB
// can do the increment and the limit check as one atomic conditional write,
// so this version is a hard limit rather than an approximation.

function fakeDdb(impl) {
  const sent = [];
  return {
    sent,
    send: vi.fn(async command => {
      sent.push(command);
      if (impl) return impl(command);
      return {};
    }),
  };
}

function conditionalFailure() {
  // Shape the SDK throws when a ConditionExpression rejects the write.
  const err = new Error('The conditional request failed');
  err.name = 'ConditionalCheckFailedException';
  return err;
}

const base = { tableName: 'rate-limit', ip: '203.0.113.7', now: 1_700_000_000_000 };

describe('checkRateLimit', () => {
  it('allows a request that is under the limit', async () => {
    const ddb = fakeDdb();
    await expect(checkRateLimit({ ddb, ...base })).resolves.toBe(true);
    expect(ddb.send).toHaveBeenCalledTimes(1);
  });

  it('refuses when the conditional write is rejected', async () => {
    const ddb = fakeDdb(() => {
      throw conditionalFailure();
    });
    await expect(checkRateLimit({ ddb, ...base })).resolves.toBe(false);
  });

  it('buckets by IP and fixed window, so the key changes each minute', async () => {
    const ddb = fakeDdb();
    await checkRateLimit({ ddb, ...base });
    await checkRateLimit({ ddb, ...base, now: base.now + WINDOW_SECONDS * 1000 });

    const keys = ddb.sent.map(c => c.input.Key.pk.S);
    expect(keys[0]).toContain('203.0.113.7');
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('keeps separate counters for separate IPs in the same window', async () => {
    const ddb = fakeDdb();
    await checkRateLimit({ ddb, ...base });
    await checkRateLimit({ ddb, ...base, ip: '198.51.100.4' });

    const [a, b] = ddb.sent.map(c => c.input.Key.pk.S);
    expect(a).not.toBe(b);
  });

  it('increments atomically and enforces the cap in the same write', async () => {
    const ddb = fakeDdb();
    await checkRateLimit({ ddb, ...base });

    const { input } = ddb.sent[0];
    // One round trip that both adds and guards -- no read-then-write gap.
    expect(input.UpdateExpression).toMatch(/ADD/);
    expect(input.ConditionExpression).toBeTruthy();
    expect(Number(input.ExpressionAttributeValues[':max'].N)).toBe(MAX_REQUESTS_PER_WINDOW);
  });

  it('sets a TTL so rows are garbage collected', async () => {
    const ddb = fakeDdb();
    await checkRateLimit({ ddb, ...base });

    const { input } = ddb.sent[0];
    const ttl = Number(input.ExpressionAttributeValues[':ttl'].N);
    // TTL is epoch SECONDS, not milliseconds -- a milliseconds value would sit
    // ~54,000 years in the future and the row would never be collected.
    expect(ttl).toBeGreaterThan(base.now / 1000);
    expect(ttl).toBeLessThan(base.now / 1000 + 3600);
  });

  it('allows the request when DynamoDB itself fails', async () => {
    // Deliberate: this is a victim-support tool. A DynamoDB outage must not
    // take the chat down. The billing alarm is the backstop for the cost risk
    // this trades away. Logged loudly so it is visible in CloudWatch.
    const ddb = fakeDdb(() => {
      throw new Error('ProvisionedThroughputExceededException');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(checkRateLimit({ ddb, ...base })).resolves.toBe(true);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
