import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime';

// THE REASON THIS MIGRATION EXISTS.
//
// The Cloudflare Worker signed its own Bedrock requests with aws4fetch using
// a long-lived AWS access key id + secret, because a Worker runs outside AWS
// and has no other way to authenticate. That key had to be stored, shipped
// and rotated by hand.
//
// Running inside Lambda, the SDK's default credential chain picks up
// temporary credentials from the function's execution role. There is no key
// to store, leak or rotate.
//
// Region: Lambda sets AWS_REGION itself and it is a RESERVED environment
// variable -- it cannot be overridden in template.yaml. The client therefore
// defaults to the function's own region, which is what we want with Bedrock
// in ca-central-1 alongside it. BEDROCK_REGION is an optional escape hatch if
// the model ever has to be called in a different region.
const client = new BedrockRuntimeClient(
  process.env.BEDROCK_REGION ? { region: process.env.BEDROCK_REGION } : {}
);

export async function converse({ system, messages, temperature = 0.3, maxTokens = 1024 }) {
  const response = await client.send(
    new ConverseCommand({
      modelId: process.env.BEDROCK_MODEL_ID,
      system,
      messages,
      inferenceConfig: { temperature, maxTokens },
    })
  );

  const textBlock = response?.output?.message?.content?.find(c => typeof c.text === 'string');
  if (!textBlock) throw new Error('Bedrock response missing text content');

  // Diagnostic-only: a reply containing resource lists plus marker syntax
  // like [COLLAPSIBLE_START] or [QUICK_REPLIES: ...] can get cut off
  // mid-structure. Surface it in CloudWatch instead of letting it look like a
  // random model quirk.
  if (response?.stopReason === 'max_tokens') {
    console.warn('Bedrock response truncated (stopReason: max_tokens)');
  }

  return textBlock.text;
}
