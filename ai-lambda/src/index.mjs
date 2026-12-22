import { DynamoDBClient } from '@aws-sdk/client-dynamodb';
import { corsHeaders, isAllowedOrigin } from './cors.mjs';
import { checkRateLimit } from './rateLimit.mjs';
import { handleChat } from './chatHandler.mjs';
import { handleStructured } from './structuredHandler.mjs';

// Created once per execution environment, outside the handler, so the
// connection is reused across warm invocations instead of being rebuilt on
// every request.
const ddb = new DynamoDBClient({});

function json(status, body, headers) {
  return {
    statusCode: status,
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(body),
  };
}

/**
 * Routes one Lambda Function URL request. Dependencies are injected so the
 * routing, CORS and failure behaviour can be tested without AWS.
 */
export async function handleRequest(event, deps) {
  const { allowedOrigins, checkLimit, chat, structured } = deps;

  // Payload format 2.0 lowercases header names.
  const origin = event?.headers?.origin ?? null;
  const headers = corsHeaders(origin, allowedOrigins);

  try {
    const method = event?.requestContext?.http?.method;

    if (method === 'OPTIONS') {
      return { statusCode: 204, headers, body: '' };
    }

    if (!isAllowedOrigin(origin, allowedOrigins)) {
      return json(403, { error: 'Origin not allowed' }, headers);
    }

    const ip = event?.requestContext?.http?.sourceIp ?? 'unknown';
    if (!(await checkLimit(ip))) {
      return json(429, { error: 'Rate limit exceeded' }, headers);
    }

    const path = event?.rawPath;
    const isChat = path === '/api/chat' && method === 'POST';
    const isStructured = path === '/api/structured' && method === 'POST';
    if (!isChat && !isStructured) {
      return json(404, { error: 'Not found' }, headers);
    }

    // Function URLs may deliver the body base64 encoded.
    let parsed;
    try {
      const raw = event.isBase64Encoded
        ? Buffer.from(event.body ?? '', 'base64').toString('utf8')
        : event.body ?? '';
      parsed = JSON.parse(raw);
    } catch {
      return json(400, { error: 'Invalid JSON body' }, headers);
    }

    const result = isChat ? await chat(parsed) : await structured(parsed);
    return json(result.status, result.body, headers);
  } catch (err) {
    // An uncaught throw would otherwise produce a bare Lambda error response
    // with no CORS headers, which the browser reports to the user as a
    // generic, undiagnosable network failure. Always return JSON with CORS
    // headers so the client sees a real error -- and never the raw message,
    // which can carry ARNs and other internals.
    console.error('lambda: uncaught error handling request', err);
    return json(500, { error: 'Internal error' }, headers);
  }
}

export const handler = event =>
  handleRequest(event, {
    allowedOrigins: (process.env.ALLOWED_ORIGINS ?? '').split(',').map(o => o.trim()).filter(Boolean),
    checkLimit: ip => checkRateLimit({ ddb, tableName: process.env.RATE_LIMIT_TABLE, ip }),
    chat: handleChat,
    structured: handleStructured,
  });
