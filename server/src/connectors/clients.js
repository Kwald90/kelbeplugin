// Which app is asking to connect. Two ways, both without a secret (public clients, PKCE):
//   - a client metadata document: the client id is an https address and we read the app's name and
//     redirect addresses from it (what Claude and ChatGPT use);
//   - registration (RFC 7591) for clients that can't: POST /api/oauth/register, capped.
// Everything an app says about itself is a claim. The redirect address is what decides who gets the code,
// so that is what the consent screen shows and what "known" is based on.
import https from 'node:https';
import dns from 'node:dns';
import { BlockList, isIP } from 'node:net';
import { randomToken } from '../lib/crypto.js';
import { OAuthError, isLoopbackRedirect, redirectHost, validRedirectUri } from './oauth.js';

const MAX_DOCUMENT = 64 * 1024;
const FETCH_MS = 5000;
/** Registered apps nobody has connected yet, over the whole server. They are deleted after a day. */
export const MAX_UNUSED_CLIENTS = 1000;

// ---- reading an address someone else chose, safely -----------------------------------

const refused4 = new BlockList();
for (const [net, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4]]) refused4.addSubnet(net, bits, 'ipv4');
const global6 = new BlockList();
global6.addSubnet('2000::', 3, 'ipv6');
const refused6 = new BlockList();
for (const [net, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) refused6.addSubnet(net, bits, 'ipv6');

/** A public internet address: not this machine, its network, the cloud metadata service or a tunnel. */
export function isPublicAddress(ip) {
  const v = isIP(ip);
  if (v === 4) return !refused4.check(ip, 'ipv4');
  return v === 6 && global6.check(ip, 'ipv6') && !refused6.check(ip, 'ipv6');
}

/** dns.lookup that refuses names with any private address. The checked address is the one connected to. */
export function publicLookup(resolve = dns.lookup) {
  return (host, options, cb) => {
    resolve(host, { all: true, verbatim: true }, (err, found) => {
      if (err) return cb(err);
      if (!found.length || !found.every((a) => isPublicAddress(a.address))) return cb(Object.assign(new Error('not a public address'), { code: 'EPRIVATE' }));
      return options?.all ? cb(null, found) : cb(null, found[0].address, found[0].family);
    });
  };
}

/** GET one JSON document: https, public addresses only, no redirects, 5 seconds, 64 KB. */
export function fetchClientDocument(url, { lookup = publicLookup() } = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, {
      method: 'GET', agent: false, lookup, signal: AbortSignal.timeout(FETCH_MS),
      headers: { accept: 'application/json', 'user-agent': 'Fishtape-Connector' },
    }, (res) => {
      const type = String(res.headers['content-type'] || '');
      if (res.statusCode !== 200 || !/^application\/(?:[a-z0-9.+-]+\+)?json\b/i.test(type)) { res.destroy(); reject(new Error(`answered ${res.statusCode}`)); return; }
      const chunks = [];
      let size = 0;
      res.on('data', (c) => { size += c.length; if (size > MAX_DOCUMENT) { res.destroy(); reject(new Error('too large')); } else chunks.push(c); });
      res.on('end', () => resolve({ text: Buffer.concat(chunks).toString('utf8'), cacheControl: String(res.headers['cache-control'] || '') }));
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

// ---- what an app says about itself ------------------------------------------------------

/** A client id that is the address of a metadata document. */
export function isDocumentClientId(id) {
  if (typeof id !== 'string' || id.length > 2000 || !id.startsWith('https://')) return false;
  let u;
  try { u = new URL(id); } catch { return false; }
  // href === id refuses dot segments, upper case hosts, default ports and anything else that parses differently.
  return u.href === id && u.pathname !== '/' && !u.hash && !u.username && !u.password && !u.port
    && !isIP(u.hostname) && !u.hostname.startsWith('[') && u.hostname.includes('.') && !u.hostname.endsWith('.');
}

/** A name safe to show: no control, invisible or direction-changing characters. */
export const cleanName = (v) => (typeof v === 'string' ? v.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100).trim() : '');

const lists = (v, want) => v === undefined || (Array.isArray(v) && v.includes(want));

/** The parts of a metadata document we use, or an OAuthError. */
export function readClientDocument(id, text) {
  const bad = (why) => new OAuthError('invalid_client', `The app's details could not be used: ${why}.`);
  let d;
  try { d = JSON.parse(text); } catch { throw bad('not valid JSON'); }
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw bad('not a client document');
  if (d.client_id !== id) throw bad('the client id inside does not match its address');
  if ('client_secret' in d) throw bad('it contains a secret');
  const name = cleanName(d.client_name);
  if (!name) throw bad('no name');
  const uris = Array.isArray(d.redirect_uris) ? d.redirect_uris.slice(0, 20).filter(validRedirectUri) : [];
  if (!uris.length) throw bad('no usable redirect address');
  // We only take public clients. ChatGPT's document prefers a signed assertion and also lists "none".
  const method = d.token_endpoint_auth_method ?? 'none';
  if (method !== 'none' && !(Array.isArray(d.token_endpoint_auth_methods_supported) && d.token_endpoint_auth_methods_supported.includes('none'))) throw bad('it needs a sign-in method we do not offer');
  if (!lists(d.grant_types, 'authorization_code') || !lists(d.response_types, 'code')) throw bad('it does not use authorization codes');
  return { id, kind: 'document', name, redirectUris: uris };
}

/** Apps we name ourselves, by the host that receives the sign-in answer. */
const KNOWN_HOSTS = { 'claude.ai': 'Claude', 'claude.com': 'Claude', 'chatgpt.com': 'ChatGPT' };

/**
 * How to present an app on the consent screen and in the list.
 * `known`: the answer goes to a host we recognise, or the app's document lives on one and the answer
 * stays on the person's own computer (Claude Code). Everything else is shown with a warning.
 */
export function describeClient(client, redirectUri) {
  const host = redirectHost(redirectUri);
  const local = isLoopbackRedirect(redirectUri);
  const documentHost = client.kind === 'document' ? new URL(client.id).hostname : null;
  const byHost = local ? null : KNOWN_HOSTS[host] || null;
  const byDocument = local && documentHost ? Boolean(KNOWN_HOSTS[documentHost]) : false;
  return { name: byHost || client.name, claimedName: client.name, redirectHost: host, local, documentHost, known: Boolean(byHost) || byDocument };
}

// ---- the lookup the routes use -------------------------------------------------------------

/**
 * @param {{ db: import('../db.js').Db, fetchDocument?: typeof fetchClientDocument, now?: () => number }} deps
 */
export function createClients({ db, fetchDocument = fetchClientDocument, now = Date.now }) {
  const cache = new Map(); // address -> { until, client } | { until, error }
  let window = 0;
  let fetched = 0;

  const remember = (id, entry) => {
    cache.delete(id);
    cache.set(id, entry);
    if (cache.size > 200) cache.delete(cache.keys().next().value);
  };

  async function fromDocument(id) {
    const hit = cache.get(id);
    if (hit && hit.until > now()) { if (hit.error) throw hit.error; return hit.client; }
    // One server-wide ceiling, so the sign-in page can't be used to send traffic at someone else.
    const minute = Math.floor(now() / 60_000);
    if (minute !== window) { window = minute; fetched = 0; }
    if (++fetched > 60) throw new OAuthError('temporarily_unavailable', 'Too many apps are connecting right now. Try again in a minute.', 429);
    try {
      const { text, cacheControl } = await fetchDocument(id);
      const client = readClientDocument(id, text);
      const age = Number(/(?:^|[\s,])max-age=(\d{1,9})/i.exec(cacheControl || '')?.[1] ?? 300);
      const ttl = /no-store|no-cache/i.test(cacheControl || '') ? 0 : Math.min(age, 86_400);
      if (ttl) remember(id, { until: now() + ttl * 1000, client });
      return client;
    } catch (e) {
      const error = e instanceof OAuthError ? e : new OAuthError('invalid_client', "The app's details could not be read from its address.");
      remember(id, { until: now() + 30_000, error });
      throw error;
    }
  }

  return {
    /** The app behind a client id, or an OAuthError. */
    async find(id) {
      if (isDocumentClientId(id)) return fromDocument(id);
      if (typeof id === 'string' && /^ftc_[A-Za-z0-9_-]{22,64}$/.test(id)) {
        const { rows } = await db.query('SELECT id, name, redirect_uris FROM connector_clients WHERE id = $1', [id]);
        if (rows[0]) return { id, kind: 'registered', name: rows[0].name, redirectUris: rows[0].redirect_uris };
      }
      throw new OAuthError('invalid_client', 'Fishtape does not know this app. Remove the connector and add it again.');
    },

    /** Is a registered client still there? (A document client needs no row.) */
    async exists(id) {
      if (isDocumentClientId(id)) return true;
      return (await db.query('SELECT 1 FROM connector_clients WHERE id = $1', [String(id).slice(0, 100)])).rows.length === 1;
    },

    /** RFC 7591 registration. Returns the client information response. */
    async register(body) {
      const bad = (why, code = 'invalid_client_metadata') => new OAuthError(code, why);
      if (!body || typeof body !== 'object' || Array.isArray(body)) throw bad('Send a JSON object.');
      const uris = body.redirect_uris;
      if (!Array.isArray(uris) || !uris.length || uris.length > 10) throw bad('Send 1 to 10 redirect_uris.', 'invalid_redirect_uri');
      if (!uris.every(validRedirectUri)) throw bad('Every redirect URI must be https, or http on localhost, without a fragment.', 'invalid_redirect_uri');
      if ((body.token_endpoint_auth_method ?? 'none') !== 'none') throw bad('Only public clients (token_endpoint_auth_method "none") with PKCE are supported.');
      if (!lists(body.grant_types, 'authorization_code') || !lists(body.response_types, 'code')) throw bad('Only the authorization code grant is supported.');
      const name = cleanName(body.client_name) || redirectHost(uris[0]);
      const { rows } = await db.query('SELECT count(*)::int AS n FROM connector_clients WHERE last_used_at IS NULL');
      if (rows[0].n >= MAX_UNUSED_CLIENTS) throw new OAuthError('temporarily_unavailable', 'Too many new apps are waiting. Try again later.', 429);
      const id = randomToken('ftc_', 24);
      const saved = await db.query('INSERT INTO connector_clients (id, name, redirect_uris) VALUES ($1, $2, $3) RETURNING created_at', [id, name, uris]);
      return {
        client_id: id, client_id_issued_at: Math.floor(saved.rows[0].created_at.getTime() / 1000), client_name: name, redirect_uris: uris,
        token_endpoint_auth_method: 'none', grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'],
      };
    },
  };
}
