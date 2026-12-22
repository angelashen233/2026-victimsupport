import { UpdateItemCommand } from '@aws-sdk/client-dynamodb';

export const WINDOW_SECONDS = 60;

// Every user turn costs 2 calls (manager classification + the answering
// agent), so this is ~20 user messages/minute/IP, not ~40. This app's target
// users (campus/shelter networks) often share one egress IP across many
// people, so the limit has to leave room for that.
export const MAX_REQUESTS_PER_WINDOW = 40;

// Keep expired rows around for one extra window before DynamoDB collects
// them. TTL deletion is best-effort and can lag by hours, which is harmless
// here: the window number is part of the key, so a stale row is simply never
// read again. TTL is garbage collection, not correctness.
const TTL_SECONDS = WINDOW_SECONDS * 2;

/**
 * Fixed-window rate limit backed by a single atomic DynamoDB write.
 *
 * The Cloudflare original read the counter and then wrote it back, which left
 * a gap where concurrent requests could overshoot the limit. Lambda makes
 * that worse -- concurrent invocations are separate execution environments
 * with no shared memory -- and on AWS every request past the limit spends
 * real money on Bedrock tokens rather than just consuming a free-tier quota.
 *
 * UpdateItem does the increment and the limit check together: the condition
 * is evaluated against the stored item, so if the counter is already at the
 * cap the write is rejected and nothing is incremented.
 */
export async function checkRateLimit({ ddb, tableName, ip, now = Date.now() }) {
  const nowSeconds = Math.floor(now / 1000);
  const windowStart = Math.floor(nowSeconds / WINDOW_SECONDS);

  const command = new UpdateItemCommand({
    TableName: tableName,
    Key: { pk: { S: `${ip}:${windowStart}` } },
    UpdateExpression: 'ADD #count :one SET #ttl = :ttl',
    // Allow the write when the row does not exist yet (first request in this
    // window) or when the counter is still below the cap.
    ConditionExpression: 'attribute_not_exists(#count) OR #count < :max',
    ExpressionAttributeNames: { '#count': 'count', '#ttl': 'expiresAt' },
    ExpressionAttributeValues: {
      ':one': { N: '1' },
      ':max': { N: String(MAX_REQUESTS_PER_WINDOW) },
      // Epoch SECONDS. DynamoDB ignores a TTL attribute in milliseconds, and
      // the rows would accumulate forever.
      ':ttl': { N: String(nowSeconds + TTL_SECONDS) },
    },
  });

  try {
    await ddb.send(command);
    return true;
  } catch (err) {
    if (err?.name === 'ConditionalCheckFailedException') return false;

    // Any other failure (throttling, outage, misconfigured table) fails OPEN.
    // This is a support tool for people who may be in crisis; a DynamoDB
    // problem must not take the chat down. The cost risk that trades away is
    // covered by the budget alarm, and this is loud in CloudWatch.
    console.warn('rateLimit: DynamoDB unavailable, allowing request', err);
    return true;
  }
}
