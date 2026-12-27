import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AI_COMPANIES, aiChoice, askAi, saveAiChoice } from '../js/lib/ai-consent.js';
import { session } from '../js/session.js';

test('every AI company the server can use has a name and says what is sent', () => {
  assert.deepEqual(Object.keys(AI_COMPANIES).sort(), ['anthropic', 'gemini', 'openai']);
  for (const c of Object.values(AI_COMPANIES)) assert.ok(c.name && c.by && c.sends.length && /^ai[A-Z]/.test(c.pref));
  assert.match(AI_COMPANIES.gemini.sends.join(' '), /walkthrough/, 'recordings only go to Google');
});

test('an unknown company is never allowed and a remembered yes is not asked again', async () => {
  session.me = { user: { id: 'u' }, session: { kind: 'user' }, prefs: { aiGemini: 'on', aiOpenai: 'off' } };
  assert.equal(await askAi({}, 'someone-new'), false);
  assert.equal(await askAi({}, undefined), false);
  assert.equal(await askAi({}, 'gemini'), true, 'no sheet needed');
  assert.equal(aiChoice('openai'), 'off');
  assert.equal(aiChoice('anthropic'), null);
});

test('a crew PIN answer lasts for this visit and is not saved to anybody', async () => {
  session.me = { user: { id: 'u' }, session: { kind: 'crew' }, prefs: { aiGemini: 'on' } };
  assert.equal(aiChoice('gemini'), null, 'the owner of the iPad did not answer for the crew');
  await saveAiChoice('gemini', true);
  assert.equal(aiChoice('gemini'), 'on');
  await saveAiChoice('gemini', false);
  assert.equal(aiChoice('gemini'), null);
});
