import { AwsClient } from 'aws4fetch';

export async function converse(env, { system, messages, temperature = 0.3, maxTokens = 1024 }) {
  const client = new AwsClient({
    accessKeyId: env.AWS_ACCESS_KEY_ID,
    secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    // Optional. Set it and the Worker can run on TEMPORARY credentials --
    // e.g. `aws login` / `aws configure export-credentials` output in
    // .dev.vars for local development -- instead of a long-lived access key.
    // Ignored when absent, so a deployed Worker using a static key is
    // unaffected.
    sessionToken: env.AWS_SESSION_TOKEN,
    region: env.AWS_REGION,
    service: 'bedrock',
  });

  const url = `https://bedrock-runtime.${env.AWS_REGION}.amazonaws.com/model/${encodeURIComponent(env.BEDROCK_MODEL_ID)}/converse`;

  const res = await client.fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      system,
      messages,
      inferenceConfig: { temperature, maxTokens },
    }),
  });

  if (!res.ok) {
    const errText = await res.text();
    throw new Error(`Bedrock responded ${res.status}: ${errText}`);
  }

  const data = await res.json();
  const textBlock = data?.output?.message?.content?.find(c => typeof c.text === 'string');
  if (!textBlock) throw new Error('Bedrock response missing text content');

  // Diagnostic-only: at maxTokens: 1024 (chat) / 2048 (structured), a reply
  // containing resource lists plus marker syntax like [COLLAPSIBLE_START]
  // or [QUICK_REPLIES: ...] can get cut off mid-structure. That was
  // previously silent -- surface it in the Worker logs so it's visible via
  // wrangler tail instead of looking like a random model quirk.
  if (data?.stopReason === 'max_tokens') {
    console.warn('Bedrock response truncated (stopReason: max_tokens)');
  }

  return textBlock.text;
}
