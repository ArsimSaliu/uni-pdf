// Tests for the optional "Ask AI" chat. The AI providers are mocked with page.route,
// so these tests never send anything to a real API.
const { test, expect } = require('@playwright/test');
const fs = require('fs');

const APP = '/app/?nosw';
const KEY = 'sk-ant-test-not-a-real-key';

async function openDemo(page) {
  await page.goto(APP);
  await page.click('#btnSample');
  await expect(page.locator('#pageCount')).toHaveText('6');
  await expect(page.locator('.page[data-page="1"] .textLayer span').first()).toBeAttached();
}

// ---- a tiny fake of the Anthropic Messages API (streamed server-sent events)
const sse = (events) => events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('');
const start = (id) => ({ type: 'message_start', message: { id, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
const textBlock = (index, text, citation) => [
  { type: 'content_block_start', index, content_block: citation ? { type: 'text', text: '', citations: [] } : { type: 'text', text: '' } },
  ...(citation ? [{ type: 'content_block_delta', index, delta: { type: 'citations_delta', citation } }] : []),
  { type: 'content_block_delta', index, delta: { type: 'text_delta', text } },
  { type: 'content_block_stop', index },
];
const end = (stop, usage) => [{ type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage }, { type: 'message_stop' }];
const CARDS = [
  { front: 'What is a process?', back: 'A program in execution.', page: 2, quote: 'A process is a program in execution.' },
  { front: 'What does the OS keep for each process?', back: 'A Process Control Block.', page: 2, quote: 'Process Control Block (PCB)' },
];

function answer({ cards }) {
  const ev = [
    start('msg_a'),
    ...textBlock(0, 'A **process** is a program in execution.'),
    ...textBlock(1, ' The OS keeps a PCB for each one', { type: 'page_location', cited_text: 'The OS keeps a Process Control Block (PCB) for each one.', document_index: 0, document_title: 'demo', start_page_number: 2, end_page_number: 3 }),
    ...textBlock(2, '.'),
  ];
  if (cards) {
    ev.push(
      { type: 'content_block_start', index: 3, content_block: { type: 'tool_use', id: 'toolu_1', name: 'propose_flashcards', input: {} } },
      { type: 'content_block_delta', index: 3, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ cards: CARDS }) } },
      { type: 'content_block_stop', index: 3 },
      ...end('tool_use', { input_tokens: 20, cache_creation_input_tokens: 5000, cache_read_input_tokens: 0, output_tokens: 120 }),
    );
  } else ev.push(...end('end_turn', { input_tokens: 20, cache_creation_input_tokens: 5000, cache_read_input_tokens: 0, output_tokens: 60 }));
  return sse(ev);
}
const afterTool = () => sse([start('msg_b'), ...textBlock(0, 'I proposed 2 flashcards.'), ...end('end_turn', { input_tokens: 5, cache_read_input_tokens: 5000, output_tokens: 8 })]);

async function mockClaude(page, opts = {}) {
  const calls = [];
  await page.route('https://api.anthropic.com/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors() });
    const url = req.url();
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ url, body, headers: await req.allHeaders() });
    if (opts.status) return route.fulfill({ status: opts.status, headers: { ...cors(), 'content-type': 'application/json' }, body: JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } }) });
    if (url.includes('/models/')) return route.fulfill({ headers: { ...cors(), 'content-type': 'application/json' }, body: JSON.stringify({ id: 'claude-opus-5-5', type: 'model' }) });
    if (url.includes('count_tokens')) return route.fulfill({ headers: { ...cors(), 'content-type': 'application/json' }, body: JSON.stringify({ input_tokens: 5000 }) });
    const last = body.messages[body.messages.length - 1];
    const isToolResult = Array.isArray(last.content) && last.content[0].type === 'tool_result';
    return route.fulfill({ headers: { ...cors(), 'content-type': 'text/event-stream' }, body: isToolResult ? afterTool() : answer({ cards: opts.cards }) });
  });
  return calls;
}
const cors = () => ({ 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' });

async function setUpClaude(page, { remember = true } = {}) {
  await page.click('.tab[data-tab="ai"]');
  await expect(page.locator('.ai-setup')).toBeVisible();
  await page.fill('.ai-setup input[type="password"]', KEY);
  const rememberBox = page.locator('.ai-check', { hasText: 'Remember the key' }).locator('input');
  if (!remember) await rememberBox.uncheck();
  await page.click('.ai-setup button:has-text("Save and start")');
  await expect(page.locator('.ai-chat')).toBeVisible();
}

async function askAI(page, text) {
  await page.fill('.ai-q', text);
  await page.press('.ai-q', 'Enter');
  await expect(page.locator('.ai-msg.bot .ai-msg-foot').last()).toBeVisible();
}

test('the AI is off until set up, and the key is only kept when asked to', async ({ page }) => {
  const calls = await mockClaude(page);
  await openDemo(page);
  await setUpClaude(page, { remember: false });
  expect(await page.evaluate(() => localStorage.getItem('aiKey.anthropic'))).toBeNull();
  expect(calls).toHaveLength(0); // nothing is sent before a question
  await page.reload();
  await page.click('.tab[data-tab="ai"]');
  await expect(page.locator('.ai-setup')).toBeVisible(); // key was only in memory

  await page.fill('.ai-setup input[type="password"]', KEY);
  await page.locator('.ai-check', { hasText: 'Remember the key' }).locator('input').check();
  await page.click('.ai-setup button:has-text("Save")');
  expect(await page.evaluate(() => localStorage.getItem('aiKey.anthropic'))).toBe(KEY);
});

test('asks about the whole lecture, streams the answer and jumps to cited pages', async ({ page }) => {
  const calls = await mockClaude(page);
  await openDemo(page);
  await setUpClaude(page);
  await askAI(page, 'What is a process?');

  const bot = page.locator('.ai-msg.bot').last();
  await expect(bot.locator('strong')).toHaveText('process');
  await expect(bot.locator('.ai-cite')).toHaveText('p. 2');
  await expect(bot.locator('.ai-usage')).toContainText('in ·');

  // The request: the whole PDF as a cached document with citations, the question, the right model.
  const msgCalls = calls.filter((c) => /\/v1\/messages(\?|$)/.test(c.url));
  expect(msgCalls).toHaveLength(1);
  const body = msgCalls[0].body;
  expect(body.model).toBe('claude-opus-5-5');
  expect(body.stream).toBe(true);
  expect(body.tools.map((t) => t.name)).toEqual(['propose_flashcards', 'propose_note']);
  expect(body.messages).toHaveLength(1);
  const [doc, q] = body.messages[0].content;
  expect(doc.type).toBe('document');
  expect(doc.source.media_type).toBe('application/pdf');
  expect(doc.citations).toEqual({ enabled: true });
  expect(doc.cache_control).toEqual({ type: 'ephemeral' });
  expect(q.text).toContain('What is a process?');
  expect(q.text).toContain("I'm looking at page 1");
  const h = msgCalls[0].headers;
  expect(h['x-api-key'] || h.authorization).toContain(KEY); // newer SDKs send the key as a Bearer token
  expect(h['anthropic-dangerous-direct-browser-access']).toBe('true');
  expect(h['anthropic-beta']).toContain('server-side-fallback');

  await bot.locator('.ai-cite').click();
  await expect(page.locator('#pageInput')).toHaveValue('2');

  // A follow-up replays the first turn without re-sending a different document.
  await askAI(page, 'And a thread?');
  const second = calls.filter((c) => /\/v1\/messages(\?|$)/.test(c.url))[1].body;
  expect(second.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'user']);
  expect(second.messages[0].content[0].type).toBe('document');
  expect(second.messages[0].content[0].source.data).toBe(doc.source.data);
});

test('the 1-hour cache option is sent to Claude and priced at 2× for the cache write', async ({ page }) => {
  const calls = await mockClaude(page);
  await openDemo(page);
  await page.click('.tab[data-tab="ai"]');
  await page.fill('.ai-setup input[type="password"]', KEY);
  await page.locator('.ai-setup .ai-field', { hasText: 'Keep the lecture cached for' }).locator('select').selectOption('1h');
  await page.click('.ai-setup button:has-text("Save and start")');
  await askAI(page, 'What is a process?');

  const body = calls.find((c) => /\/v1\/messages(\?|$)/.test(c.url)).body;
  expect(body.cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
  expect(body.messages[0].content[0].cache_control).toEqual({ type: 'ephemeral', ttl: '1h' });
  // 20 in × $4 + 5000 cache write × $4 × 2 + 60 out × $20, per million tokens = $0.04128
  const cost = await page.evaluate(() => {
    const P = window.UNIPDF_AI_PROVIDERS;
    const usage = { input_tokens: 20, cache_creation_input_tokens: 5000, cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 5000 }, output_tokens: 60 };
    return P.create({ provider: 'anthropic', model: 'claude-opus-5-5', cacheTtl: '1h' }, 'k').cost(usage, 'claude-opus-5-5');
  });
  expect(cost).toBeCloseTo(0.04128, 6);
});

test('saves an answer into the page notes, with undo, and it survives a reload', async ({ page }) => {
  await mockClaude(page);
  await openDemo(page);
  await setUpClaude(page);
  await askAI(page, 'What is a process?');
  await page.locator('.ai-msg.bot .ai-msg-foot button:has-text("Save")').click();
  await page.locator('.ai-save-menu button:has-text("Add to page 1 notes")').click();
  await expect(page.locator('#toastMsg')).toContainText('Saved to the notes of page 1');

  await page.click('.tab[data-tab="page"]');
  await expect(page.locator('#pageNote')).toHaveValue(/✦ AI: A process is a program in execution\. The OS keeps a PCB for each one \(p\. 2\)\./);

  await page.click('#toastAction'); // Undo
  await expect(page.locator('#pageNote')).toHaveValue('');

  await page.click('.tab[data-tab="ai"]');
  await page.locator('.ai-msg.bot .ai-msg-foot button:has-text("Save")').click();
  await page.locator('.ai-save-menu button:has-text("Add to lecture notes")').click();
  await expect(page.locator('#saveState')).toHaveText('Saved ✓');
  await page.reload();
  await expect(page.locator('#docNote')).toHaveValue(/^✦ AI: A process/);
  // The chat itself is kept per lecture.
  await page.click('.tab[data-tab="ai"]');
  await expect(page.locator('.ai-msg.user')).toHaveText('What is a process?');
});

test('AI flashcards highlight their quote, join study mode and can be undone', async ({ page }) => {
  await mockClaude(page, { cards: true });
  await openDemo(page);
  await setUpClaude(page);
  await askAI(page, 'Make flashcards from page 2.');
  const cards = page.locator('.ai-cards .ai-card');
  await expect(cards).toHaveCount(2);
  await expect(page.locator('.ai-msg.bot .ai-md').first()).toContainText('I proposed 2 flashcards.');
  await cards.nth(1).locator('.ai-card-front').fill('What is a PCB?');
  await page.click('.ai-cards button:has-text("Save 2 cards")');
  await expect(page.locator('#toastMsg')).toContainText('Saved 2 flashcards');

  const annotations = () => page.evaluate(() => new Promise((resolve) => {
    setTimeout(() => {
      const r = indexedDB.open('lecture-pdf-notes');
      r.onsuccess = () => {
        const q = r.result.transaction('docs').objectStore('docs').getAll();
        q.onsuccess = () => { r.result.close(); resolve(q.result[0].annotations); };
      };
    }, 600); // after the debounced save
  }));
  let saved = await annotations();
  expect(saved).toHaveLength(2);
  expect(saved.every((a) => a.ai && a.type === 'text' && a.page === 2 && a.rects.length)).toBe(true);
  expect(saved.map((a) => a.front)).toEqual(['What is a process?', 'What is a PCB?']);
  expect(saved[0].text).toBe('A process is a program in execution.');
  await expect(page.locator('.ai-cards')).toContainText('Saved 2 cards');

  // One Undo removes the whole batch, and the preview can be saved again.
  await page.click('#toastAction');
  expect(await annotations()).toHaveLength(0);
  await page.click('.ai-cards button:has-text("Save 2 cards")');
  await expect(page.locator('.ai-cards')).toContainText('Saved 2 cards');
  saved = await annotations();
  expect(saved).toHaveLength(2);

  // Study mode shows the AI's question on the front and the answer on the back.
  await page.click('#btnStudy');
  await page.click('#studyStart');
  await expect(page.locator('#cardFront')).toContainText(/What is a (process|PCB)\?/);
});

test('asking about selected text can attach the answer as a highlight note', async ({ page }) => {
  await mockClaude(page);
  await openDemo(page);
  await setUpClaude(page);
  await page.evaluate(() => {
    const s = [...document.querySelectorAll('.page[data-page="1"] .textLayer span')].find((x) => x.textContent.includes('Processes'));
    const r = document.createRange();
    r.selectNodeContents(s);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
    document.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, shiftKey: true }));
  });
  await expect(page.locator('#selToolbar')).toBeVisible();
  await page.click('#selAsk');
  await expect(page.locator('.ai-ctx-chip').first()).toContainText('p. 1: “Processes');
  await askAI(page, 'Explain this');
  await expect(page.locator('.ai-msg.user .ai-msg-quote')).toContainText('Processes');
  await page.locator('.ai-msg.bot .ai-msg-foot button:has-text("Save")').click();
  await page.locator('.ai-save-menu button:has-text("Highlight the passage")').click();
  await expect(page.locator('.page[data-page="1"] .hl')).toHaveCount(1);
  await page.click('.tab[data-tab="page"]');
  await expect(page.locator('#pageAnnots .annot .ai-badge')).toBeVisible();
  await expect(page.locator('#pageAnnots .annot-note')).toHaveValue(/A process is a program in execution/);
});

test('a rejected key shows a clear message and a way to fix it', async ({ page }) => {
  await mockClaude(page, { status: 401 });
  await openDemo(page);
  await setUpClaude(page);
  await page.fill('.ai-q', 'Hello?');
  await page.press('.ai-q', 'Enter');
  await expect(page.locator('.ai-err')).toContainText('The API key was not accepted');
  await page.click('.ai-err button:has-text("AI settings")');
  await expect(page.locator('.ai-setup')).toBeVisible();
});

test('backups keep chats but never the API key', async ({ page }) => {
  await mockClaude(page);
  await openDemo(page);
  await setUpClaude(page);
  await askAI(page, 'What is a process?');
  await page.click('#btnLibrary');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnBackupAll')]);
  const text = fs.readFileSync(await dl.path(), 'utf8');
  expect(text).not.toContain(KEY);
  const data = JSON.parse(text);
  expect(data.chats).toHaveLength(1);
  expect(data.chats[0].messages[0].text).toBe('What is a process?');
  // The saved chat holds a marker instead of a copy of the PDF.
  expect(JSON.stringify(data.chats[0])).not.toContain(data.docs[0].pdf.slice(0, 200));
});

test('works with an OpenAI-compatible endpoint, with page references', async ({ page }) => {
  const bodies = [];
  await page.route('https://api.openai.com/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors() });
    bodies.push(JSON.parse(route.request().postData()));
    const chunk = (delta, finish) => `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'gpt-test', choices: [{ index: 0, delta, finish_reason: finish || null }] })}\n\n`;
    const body = chunk({ role: 'assistant', content: 'Round robin gives each process a time slice ' }) + chunk({ content: '[p. 5].' }) + chunk({}, 'stop')
      + `data: ${JSON.stringify({ id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'gpt-test', choices: [], usage: { prompt_tokens: 900, completion_tokens: 12 } })}\n\ndata: [DONE]\n\n`;
    return route.fulfill({ headers: { ...cors(), 'content-type': 'text/event-stream' }, body });
  });
  await openDemo(page);
  await page.click('.tab[data-tab="ai"]');
  await page.click('.ai-prov button:has-text("Others")');
  await page.fill('.ai-setup input[type="password"]', 'sk-test-not-real');
  await page.fill('.ai-setup input[placeholder="model name"]', 'gpt-test');
  await page.click('.ai-setup button:has-text("Save and start")');
  await askAI(page, 'What is round robin?');
  await expect(page.locator('.ai-msg.bot .ai-cite')).toHaveText('p. 5');
  expect(bodies[0].model).toBe('gpt-test');
  expect(bodies[0].messages[0].role).toBe('system');
  expect(bodies[0].messages[0].content).toContain('<page n="5">');
  expect(bodies[0].messages[0].content).toContain('Round Robin');
});

test('works with Gemini: lists models, sends the PDF, page references and flashcards', async ({ page }) => {
  const calls = [];
  const GKEY = 'AIza-test-not-a-real-key';
  await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
    const req = route.request();
    if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors() });
    const url = req.url();
    const body = req.postData() ? JSON.parse(req.postData()) : null;
    calls.push({ url, body, headers: await req.allHeaders() });
    const json = (o) => route.fulfill({ headers: { ...cors(), 'content-type': 'application/json' }, body: JSON.stringify(o) });
    if (/\/models(\?|$)/.test(url)) {
      return json({ models: [
        { name: 'models/gemini-test-flash', displayName: 'Gemini Test Flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
        { name: 'models/text-embedding-test', displayName: 'Embedding', supportedGenerationMethods: ['embedContent'] },
      ] });
    }
    if (url.includes(':countTokens')) return json({ totalTokens: 4000 });
    const chunk = (o) => `data: ${JSON.stringify(o)}\r\n\r\n`;
    const last = body.contents[body.contents.length - 1];
    let out;
    if (last.parts[0].functionResponse) {
      out = chunk({ candidates: [{ content: { role: 'model', parts: [{ text: 'I proposed 1 flashcard.' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 4100, cachedContentTokenCount: 4000, candidatesTokenCount: 6 } });
    } else {
      out = chunk({ candidates: [{ content: { role: 'model', parts: [{ text: 'A **process** is a program in execution ' }] } }] })
        + chunk({ candidates: [{ content: { role: 'model', parts: [{ text: '[p. 2].' }] } }] })
        + chunk({ candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'propose_flashcards', args: { cards: [CARDS[0]] } }, thoughtSignature: 'sig-123' }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 4100, candidatesTokenCount: 50 } });
    }
    return route.fulfill({ headers: { ...cors(), 'content-type': 'text/event-stream' }, body: out });
  });

  await openDemo(page);
  await page.click('.tab[data-tab="ai"]');
  await page.click('.ai-prov button:has-text("Gemini")');
  await expect(page.locator('.ai-notice')).toContainText('Free Gemini keys');
  await page.fill('.ai-setup input[type="password"]', GKEY);
  await page.click('.ai-setup button:has-text("Load my models")');
  await expect(page.locator('.ai-setup input[list="aiGemModels"]')).toHaveValue('gemini-test-flash');
  await expect(page.locator('#aiGemModels option')).toHaveCount(1); // only chat models
  await page.click('.ai-setup button:has-text("Save and start")');
  await askAI(page, 'What is a process? Make a flashcard.');

  const bot = page.locator('.ai-msg.bot').last();
  await expect(bot.locator('.ai-md .ai-cite').first()).toHaveText('p. 2');
  await expect(bot).toContainText('I proposed 1 flashcard.');
  await expect(page.locator('.ai-cards .ai-card')).toHaveCount(1);

  const gen = calls.filter((c) => c.url.includes(':streamGenerateContent'));
  expect(gen).toHaveLength(2);
  expect(gen[0].url).toContain('models/gemini-test-flash:streamGenerateContent');
  expect(gen[0].headers['x-goog-api-key'] || gen[0].url).toContain(GKEY);
  const first = gen[0].body;
  expect(first.contents).toHaveLength(1);
  expect(first.contents[0].parts[0].inlineData.mimeType).toBe('application/pdf');
  expect(first.contents[0].parts.at(-1).text).toContain('What is a process?');
  expect(JSON.stringify(first.systemInstruction)).toContain('[p. 7]');
  expect(first.tools[0].functionDeclarations.map((f) => f.name)).toEqual(['propose_flashcards', 'propose_note']);
  // The tool round trip: the model turn goes back unchanged (thought signature kept), then the function response.
  const second = gen[1].body.contents;
  expect(second.map((c) => c.role)).toEqual(['user', 'model', 'user']);
  expect(second[1].parts.find((p) => p.functionCall).thoughtSignature).toBe('sig-123');
  expect(second[2].parts[0].functionResponse.name).toBe('propose_flashcards');

  // A follow-up question replays the whole first turn, with the same PDF put back in place of the saved marker.
  await askAI(page, 'And a thread?');
  const follow = calls.filter((c) => c.url.includes(':streamGenerateContent'))[2].body.contents;
  expect(follow.map((c) => c.role)).toEqual(['user', 'model', 'user', 'model', 'user']);
  expect(follow[0].parts[0].inlineData.data).toBe(first.contents[0].parts[0].inlineData.data);
  expect(follow[4].parts.some((p) => p.inlineData)).toBe(false);

  // The saved chat keeps a marker instead of the PDF, and never the key.
  await page.click('#btnLibrary');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnBackupAll')]);
  const text = fs.readFileSync(await dl.path(), 'utf8');
  expect(text).not.toContain(GKEY);
  const data = JSON.parse(text);
  expect(JSON.stringify(data.chats)).not.toContain(data.docs[0].pdf.slice(0, 200));
});

test('a wrong Gemini key (400 "API key not valid") shows the key message', async ({ page }) => {
  await page.route('https://generativelanguage.googleapis.com/**', (route) => route.fulfill({
    status: 400, headers: { ...cors(), 'content-type': 'application/json' },
    body: JSON.stringify({ error: { code: 400, message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } }),
  }));
  await openDemo(page);
  await page.click('.tab[data-tab="ai"]');
  await page.click('.ai-prov button:has-text("Gemini")');
  await page.fill('.ai-setup input[type="password"]', 'AIza-wrong');
  await page.fill('.ai-setup input[list="aiGemModels"]', 'gemini-test-flash');
  await page.click('.ai-setup button:has-text("Save and start")');
  await page.fill('.ai-q', 'Hello?');
  await page.press('.ai-q', 'Enter');
  await expect(page.locator('.ai-err')).toContainText('The API key was not accepted');
  await expect(page.locator('.ai-err button:has-text("AI settings")')).toBeVisible();
});

test('Stop ends a Gemini answer cleanly', async ({ page }) => {
  await page.route('https://generativelanguage.googleapis.com/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors() });
    await new Promise((r) => setTimeout(r, 4000));
    return route.fulfill({ headers: { ...cors(), 'content-type': 'text/event-stream' }, body: 'data: {"candidates":[{"content":{"role":"model","parts":[{"text":"late"}]},"finishReason":"STOP"}]}\n\n' }).catch(() => {});
  });
  await openDemo(page);
  await page.click('.tab[data-tab="ai"]');
  await page.click('.ai-prov button:has-text("Gemini")');
  await page.fill('.ai-setup input[type="password"]', 'AIza-test');
  await page.fill('.ai-setup input[list="aiGemModels"]', 'gemini-test-flash');
  await page.click('.ai-setup button:has-text("Save and start")');
  await page.fill('.ai-q', 'Hello?');
  await page.press('.ai-q', 'Enter');
  await expect(page.locator('.ai-send')).toHaveAttribute('title', 'Stop (Esc)');
  await page.click('.ai-send');
  await expect(page.locator('.ai-msg.bot')).toContainText('Stopped');
  await expect(page.locator('.ai-err')).not.toContainText('Something went wrong');
  await expect(page.locator('.ai-send')).toHaveAttribute('title', 'Send (Enter)');
});
