import { converse } from './bedrock.mjs';
import { trimHistoryToBudget, clampMaxTokens } from './tokenBudget.mjs';

// Ported from ai-worker/src/chatHandler.js. Behaviour is unchanged; the only
// difference is the interface -- it takes an already-parsed body and returns
// a plain { status, body } object instead of a Request/Response pair, since
// Lambda has no fetch-style Request.

function partToConverseContent(part) {
  if (!part || typeof part !== 'object') return null; // malformed entry -- filtered out below
  if (typeof part.text === 'string') return { text: part.text };
  return null; // image parts are stripped client-side before reaching here
}

function contentToConverseMessage(content) {
  const parts = Array.isArray(content.parts) ? content.parts : [];
  return {
    role: content.role === 'model' ? 'assistant' : 'user',
    content: parts.map(partToConverseContent).filter(Boolean),
  };
}

export async function handleChat(body) {
  if (typeof body !== 'object' || body === null) {
    return { status: 400, body: { error: 'Invalid request body' } };
  }

  const { systemInstruction, history, message, maxTokens } = body;
  if (typeof systemInstruction !== 'string' || !Array.isArray(message)) {
    return { status: 400, body: { error: 'Invalid request body' } };
  }

  if (
    Array.isArray(history) &&
    !history.every(c => c && typeof c === 'object' && Array.isArray(c.parts))
  ) {
    return { status: 400, body: { error: 'Invalid request body' } };
  }

  // Clamped, never trusted -- the manager agent sends a very small budget so
  // it cannot answer the user in place of emitting a routing tag, but this is
  // a public, billed endpoint and an unbounded value is an abuse vector.
  const outputTokens = clampMaxTokens(maxTokens);

  const mappedHistory = Array.isArray(history) ? history.map(contentToConverseMessage) : [];
  const currentMessage = { role: 'user', content: message.map(partToConverseContent).filter(Boolean) };

  // Server-side backstop: trims history to fit Bedrock's real context window
  // regardless of what a client sends.
  const trimmedHistory = trimHistoryToBudget(systemInstruction, mappedHistory, currentMessage, outputTokens);
  const messages = [...trimmedHistory, currentMessage];

  try {
    const text = await converse({
      system: [{ text: systemInstruction }],
      messages,
      temperature: 0.3,
      maxTokens: outputTokens,
    });
    return { status: 200, body: { text } };
  } catch (err) {
    console.error('chat: Bedrock request failed', err);
    return { status: 502, body: { error: 'Bedrock request failed' } };
  }
}
