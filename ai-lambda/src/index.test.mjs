import { describe, it, expect, vi } from 'vitest';
import { handleRequest } from './index.mjs';

// Lambda Function URLs deliver payload format 2.0, which differs from the
// Cloudflare Request object the original router was written against in ways
// that are easy to get wrong:
//   - header names arrive LOWERCASED
//   - the body is a string, and may be base64 encoded
//   - method and client IP live under requestContext.http
// These tests pin all three.

const ALLOWED = ['http://localhost:5174', 'https://angelashen233.github.io'];

function event({
  method = 'POST',
  path = '/api/chat',
  origin = 'https://angelashen233.github.io',
  body = JSON.stringify({ hello: 'world' }),
  isBase64Encoded = false,
  sourceIp = '203.0.113.7',
} = {}) {
  const headers = { 'content-type': 'application/json' };
  if (origin !== null) headers.origin = origin;
  return {
    rawPath: path,
    headers,
    body,
    isBase64Encoded,
    requestContext: { http: { method, sourceIp } },
  };
}

function deps(overrides = {}) {
  return {
    allowedOrigins: ALLOWED,
    checkLimit: vi.fn(async () => true),
    chat: vi.fn(async () => ({ status: 200, body: { text: 'hi' } })),
    structured: vi.fn(async () => ({ status: 200, body: { ok: true } })),
    ...overrides,
  };
}

describe('CORS and origin enforcement', () => {
  it('answers a preflight without calling a handler', async () => {
    const d = deps();
    const res = await handleRequest(event({ method: 'OPTIONS' }), d);

    expect(res.statusCode).toBe(204);
    expect(res.headers['Access-Control-Allow-Origin']).toBe('https://angelashen233.github.io');
    expect(d.chat).not.toHaveBeenCalled();
  });

  it('rejects an origin that is not on the list', async () => {
    const d = deps();
    const res = await handleRequest(event({ origin: 'https://evil.example' }), d);

    expect(res.statusCode).toBe(403);
    expect(d.chat).not.toHaveBeenCalled();
  });

  it('rejects a request with no Origin header at all', async () => {
    const res = await handleRequest(event({ origin: null }), deps());
    expect(res.statusCode).toBe(403);
  });

  it('reads the Origin header despite payload 2.0 lowercasing it', async () => {
    const res = await handleRequest(event(), deps());
    expect(res.statusCode).toBe(200);
    expect(res.headers['Access-Control-Allow-Origin']).toBe('https://angelashen233.github.io');
  });
});

describe('routing', () => {
  it('dispatches POST /api/chat', async () => {
    const d = deps();
    const res = await handleRequest(event({ path: '/api/chat' }), d);

    expect(d.chat).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ text: 'hi' });
  });

  it('dispatches POST /api/structured', async () => {
    const d = deps();
    await handleRequest(event({ path: '/api/structured' }), d);
    expect(d.structured).toHaveBeenCalledTimes(1);
  });

  it('404s an unknown path', async () => {
    const res = await handleRequest(event({ path: '/api/nope' }), deps());
    expect(res.statusCode).toBe(404);
  });

  it('404s a GET to a known path', async () => {
    const res = await handleRequest(event({ method: 'GET' }), deps());
    expect(res.statusCode).toBe(404);
  });
});

describe('body handling', () => {
  it('parses a plain JSON body', async () => {
    const d = deps();
    await handleRequest(event({ body: JSON.stringify({ a: 1 }) }), d);
    expect(d.chat).toHaveBeenCalledWith({ a: 1 });
  });

  it('decodes a base64 body, which Function URLs may send', async () => {
    const d = deps();
    const raw = JSON.stringify({ a: 2 });
    await handleRequest(
      event({ body: Buffer.from(raw).toString('base64'), isBase64Encoded: true }),
      d
    );
    expect(d.chat).toHaveBeenCalledWith({ a: 2 });
  });

  it('400s a body that is not valid JSON', async () => {
    const res = await handleRequest(event({ body: 'not json' }), deps());
    expect(res.statusCode).toBe(400);
  });
});

describe('rate limiting', () => {
  it('429s when the limiter refuses', async () => {
    const d = deps({ checkLimit: vi.fn(async () => false) });
    const res = await handleRequest(event(), d);

    expect(res.statusCode).toBe(429);
    expect(res.headers['Access-Control-Allow-Origin']).toBeTruthy();
    expect(d.chat).not.toHaveBeenCalled();
  });

  it('passes the caller IP to the limiter', async () => {
    const d = deps();
    await handleRequest(event({ sourceIp: '198.51.100.9' }), d);
    expect(d.checkLimit).toHaveBeenCalledWith('198.51.100.9');
  });
});

describe('failure handling', () => {
  // The Cloudflare version learned this the hard way: an uncaught throw
  // produced an error page with no CORS headers, which the browser reports as
  // an undiagnosable network failure rather than a real error.
  it('returns 500 WITH CORS headers when a handler throws', async () => {
    const d = deps({
      chat: vi.fn(async () => {
        throw new Error('boom');
      }),
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await handleRequest(event(), d);

    expect(res.statusCode).toBe(500);
    expect(res.headers['Access-Control-Allow-Origin']).toBe('https://angelashen233.github.io');
    expect(JSON.parse(res.body).error).toBeTruthy();
    err.mockRestore();
  });

  it('does not leak the internal error message to the client', async () => {
    const d = deps({
      chat: vi.fn(async () => {
        throw new Error('arn:aws:secret-detail-leak');
      }),
    });
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});

    const res = await handleRequest(event(), d);

    expect(res.body).not.toContain('secret-detail-leak');
    err.mockRestore();
  });
});
