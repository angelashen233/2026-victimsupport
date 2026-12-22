// Behaviour carried over unchanged from the Cloudflare Worker (since removed).
//
// CORS is handled here in code rather than by the Function URL's own Cors
// configuration, deliberately. The Function URL setting can only add headers;
// it cannot reject a disallowed origin with a 403, and if both were enabled
// the responses would carry duplicate Access-Control-Allow-Origin headers,
// which browsers reject outright. Leave Cors unset in template.yaml.

export function corsHeaders(origin, allowedOrigins) {
  const allowOrigin = origin && allowedOrigins.includes(origin) ? origin : allowedOrigins[0];
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

export function isAllowedOrigin(origin, allowedOrigins) {
  return !!origin && allowedOrigins.includes(origin);
}
