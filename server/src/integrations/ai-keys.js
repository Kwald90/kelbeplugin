// OpenAI and Google Gemini: check a company's own key with a free, read-only call (list models).
// The key goes in a header, never in the URL. services/invoice-ai.js uses the keys.
import { ProviderError, httpFailure, request } from './http.js';

export async function testOpenai({ apiKey }) {
  const r = await request('openai', 'https://api.openai.com/v1/models', { headers: { authorization: `Bearer ${apiKey}` } });
  if (r.ok) return { status: 'ok', message: 'Connected.' };
  const code = r.json?.error?.code || r.json?.error?.type || null;
  if (r.status === 401) throw new ProviderError('openai', 'OpenAI refused the key. Create a new one at platform.openai.com > API keys.', { status: 401, code, kind: 'auth' });
  if (r.status === 403) throw new ProviderError('openai', 'This key is not allowed to list models. Give it the Models (read) and Responses (write) permissions.', { status: 403, code, kind: 'auth' });
  throw httpFailure('openai', r.status, r.json?.error?.message, code);
}

export async function testGemini({ apiKey }) {
  const r = await request('gemini', 'https://generativelanguage.googleapis.com/v1beta/models?pageSize=1', { headers: { 'x-goog-api-key': apiKey } });
  if (r.ok) return { status: 'ok', message: 'Connected.' };
  const code = r.json?.error?.status || null;
  if (r.status === 400 || r.status === 401 || r.status === 403) throw new ProviderError('gemini', 'Google refused the key. Create a new one in Google AI Studio > API keys.', { status: r.status, code, kind: 'auth' });
  throw httpFailure('gemini', r.status, r.json?.error?.message, code);
}
