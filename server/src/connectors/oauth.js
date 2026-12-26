// Connected apps (docs/ai/connectors.md): the OAuth rules that need no database. Scopes, redirect
// addresses, the resource (audience) check, PKCE and the two discovery documents.
import { createHash } from 'node:crypto';
import { safeEqual } from '../lib/crypto.js';

export const SCOPE_READ = 'fishtape.read';
export const SCOPE_WRITE = 'fishtape.write';
export const SCOPES = [SCOPE_READ, SCOPE_WRITE];

export const ACCESS_PREFIX = 'fto_at_';
export const REFRESH_PREFIX = 'fto_rt_';
export const CODE_PREFIX = 'fto_ac_';
export const looksLikeAccessToken = (t) => typeof t === 'string' && /^fto_at_[A-Za-z0-9_-]{43}$/.test(t);
export const looksLikeRefreshToken = (t) => typeof t === 'string' && /^fto_rt_[A-Za-z0-9_-]{43}$/.test(t);
export const looksLikeCode = (t) => typeof t === 'string' && /^fto_ac_[A-Za-z0-9_-]{43}$/.test(t);

/** An OAuth error answer: { error, error_description } with an RFC 6749 / 7591 / 8707 code. */
export class OAuthError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.oauth = code;
    this.statusCode = status;
  }
}

export const issuerOf = (config) => config.publicOrigin;
export const resourceOf = (config) => `${config.publicOrigin}/api/mcp`;
export const resourceMetadataUrl = (config) => `${config.publicOrigin}/.well-known/oauth-protected-resource/api/mcp`;

/** Known scopes in a scope string, write including read. Unknown ones are dropped (RFC 6749 3.3). */
export function parseScopes(value) {
  const asked = new Set(String(value ?? '').split(' ').filter(Boolean));
  if (asked.has(SCOPE_WRITE)) return [SCOPE_READ, SCOPE_WRITE];
  return asked.has(SCOPE_READ) ? [SCOPE_READ] : [];
}

/** Is this `resource` parameter our MCP address? Scheme and host in any case, nothing else different. */
export function isOurResource(value, config) {
  if (typeof value !== 'string' || value.length > 500 || value.includes('#')) return false;
  try { return new URL(value).href === new URL(resourceOf(config)).href; } catch { return false; }
}

const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]']);
const PRINTABLE = /^[\x21-\x7e]+$/;

function parseRedirect(uri) {
  if (typeof uri !== 'string' || uri.length > 2000 || !PRINTABLE.test(uri) || /[\\#"<>]/.test(uri)) return null;
  let u;
  try { u = new URL(uri); } catch { return null; }
  if (u.username || u.password || !u.hostname) return null;
  if (u.protocol === 'https:') return u;
  return u.protocol === 'http:' && LOOPBACK.has(u.hostname) ? u : null;
}

/** https anywhere, or plain http to the person's own computer. */
export const validRedirectUri = (uri) => parseRedirect(uri) !== null;
export const isLoopbackRedirect = (uri) => LOOPBACK.has(parseRedirect(uri)?.hostname);
export const redirectHost = (uri) => parseRedirect(uri)?.hostname || '';

/**
 * Exact match, with the one exception RFC 8252 7.3 asks for: an app on the person's own computer picks
 * a free port each time, so the port of an http loopback address is ignored. Host and path never are.
 */
export function redirectAllowed(registered, asked) {
  const a = parseRedirect(asked);
  if (!a) return false;
  return registered.some((r) => {
    if (r === asked) return true;
    const b = parseRedirect(r);
    return Boolean(b) && a.protocol === 'http:' && b.protocol === 'http:' && LOOPBACK.has(b.hostname)
      && a.hostname === b.hostname && a.pathname === b.pathname && a.search === b.search;
  });
}

/** The redirect address with the answer added. `iss` goes on every answer, errors too (RFC 9207). */
export function redirectWith(uri, params, config) {
  const u = new URL(uri);
  for (const [k, v] of Object.entries({ ...params, iss: issuerOf(config) })) if (v != null) u.searchParams.set(k, v);
  return u.href;
}

export const validChallenge = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v);

/** PKCE S256: does the verifier hash to the challenge stored with the code? */
export function pkceMatches(verifier, challenge) {
  if (typeof verifier !== 'string' || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) return false;
  return safeEqual(createHash('sha256').update(verifier, 'ascii').digest('base64url'), challenge);
}

/** RFC 9728: who issues tokens for /api/mcp. */
export function protectedResourceMetadata(config) {
  return {
    resource: resourceOf(config),
    resource_name: 'Fishtape',
    authorization_servers: [issuerOf(config)],
    scopes_supported: SCOPES,
    bearer_methods_supported: ['header'],
  };
}

/** RFC 8414: how to sign in. Public clients only, PKCE S256 only. */
export function authorizationServerMetadata(config) {
  const o = config.publicOrigin;
  return {
    issuer: issuerOf(config),
    authorization_endpoint: `${o}/api/oauth/authorize`,
    token_endpoint: `${o}/api/oauth/token`,
    registration_endpoint: `${o}/api/oauth/register`,
    revocation_endpoint: `${o}/api/oauth/revoke`,
    scopes_supported: SCOPES,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

/** The WWW-Authenticate value that tells an MCP client where to sign in (or what more it needs). */
export function bearerChallenge(config, { error, description, scopes = SCOPES } = {}) {
  const parts = [];
  if (error) parts.push(`error="${error}"`);
  if (description) parts.push(`error_description="${description.replace(/["\\]/g, '')}"`);
  parts.push(`resource_metadata="${resourceMetadataUrl(config)}"`, `scope="${scopes.join(' ')}"`);
  return `Bearer ${parts.join(', ')}`;
}
