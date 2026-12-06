/* uni-pdf AI providers: one small interface over the official Anthropic and OpenAI SDKs.
 * Loaded on demand (with vendor/anthropic-sdk.js or vendor/openai-sdk.js) by ai.js.
 *
 *   const p = UNIPDF_AI_PROVIDERS.create(settings, key);
 *   for await (const ev of p.stream(req)) { ... }
 *
 * req = { lecture, history, question, signal }
 *   lecture  = { title, mode: 'pdf'|'text', pdfBase64, pages: [string], numPages }
 *   history  = earlier turns: [{ role: 'user'|'assistant', text, raw?, rawFor? }]
 *              (raw = the provider's own content, replayed unchanged for prompt caching)
 *   question = { text, quote?: {page, text}, image?: dataURL, notes?: string, page?: number }
 *
 * Events: {type:'text', text} {type:'cite', page, quote} {type:'tool', name, input}
 *         {type:'usage', usage} {type:'done', raw, rawFor, stop} */
(() => {
  'use strict';

  // ------------------------------------------------------------------ shared prompt + tools
  const SYSTEM = `You are the study assistant inside uni-pdf, an app where a university student reads lecture slides and takes notes on them. The student has one lecture open and asks you about it. The lecture is attached at the start of the conversation.

How to answer:
- Base your answers on the lecture. When something is not covered by the slides, say so in one short sentence, then answer from general knowledge.
- Answer in the language the student writes in, even if the slides use another language.
- Be clear and compact, like a good tutor: short paragraphs, bullet lists where they help, **bold** for key terms. Put formulas in \`inline code\` or plain text, not LaTeX.
- The student may tell you which page they are looking at, quote a passage, or share their own notes. Use that to understand short questions like "explain this".

Saving into the student's notes:
- You cannot change the student's notes yourself. The app has two tools that show the student a preview they can save with one click.
- When the student asks for flashcards, quiz cards or "cards from this page", call propose_flashcards. Each card: "front" is a question, "back" is a short answer (at most 2 sentences), "page" is the page number, "quote" is a short passage (3 to 15 words) copied character for character from that page, which the app highlights on the slide. Make 3 to 10 cards unless asked for another number.
- When the student asks you to write, add or save something to their notes (a summary, an explanation for a page, answers to their questions), call propose_note with the text to save and the page it belongs to (page 0 means the general lecture notes).
- After calling a tool, say in one sentence what you proposed. Never claim that something was saved.`;

  const TOOL_DEFS = [
    {
      name: 'propose_flashcards',
      description: 'Show the student flashcards they can review and save into their notes. Each card is anchored to a quote on a slide and joins the app\'s spaced-repetition study mode.',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['cards'],
        properties: {
          cards: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['front', 'back', 'page', 'quote'],
              properties: {
                front: { type: 'string', description: 'The question.' },
                back: { type: 'string', description: 'The answer, at most 2 sentences.' },
                page: { type: 'integer', description: 'Page number (1-based) the card is about.' },
                quote: { type: 'string', description: 'A short passage copied exactly from that page.' },
              },
            },
          },
        },
      },
    },
    {
      name: 'propose_note',
      description: 'Show the student a note they can save into their notes for one page, or into the general lecture notes.',
      schema: {
        type: 'object',
        additionalProperties: false,
        required: ['page', 'text'],
        properties: {
          page: { type: 'integer', description: 'Page number (1-based), or 0 for the general lecture notes.' },
          text: { type: 'string', description: 'The note, in Markdown.' },
        },
      },
    },
  ];
  const TOOL_RESULT = 'Shown to the student as a preview. They decide what to save.';
  const DOC_MARK = 'uni_pdf_lecture'; // stands in for the lecture document in saved chats

  // The volatile part of a question (page, quote, notes) goes into the new user turn,
  // never into the system prompt, so everything before it stays cached.
  function questionText(q, citeHint) {
    const parts = [];
    if (q.notes) parts.push(`<my_notes>\n${q.notes}\n</my_notes>`);
    if (q.page) parts.push(`(I'm looking at page ${q.page}.)`);
    if (q.quote) parts.push(`About this passage on page ${q.quote.page}:\n"${q.quote.text}"`);
    parts.push(q.text);
    if (citeHint) parts.push(citeHint);
    return parts.join('\n\n');
  }

  const dataUrlParts = (url) => {
    const m = /^data:([^;]+);base64,(.*)$/.exec(url || '');
    return m ? { mediaType: m[1], data: m[2] } : null;
  };

  // ------------------------------------------------------------------ Claude (Anthropic)
  const CLAUDE_MODELS = [
    { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', hint: 'best answers', price: [4, 20, 0.2] },
    { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5', hint: 'fast and good', price: [2, 10, 0.1] },
    { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5', hint: 'cheapest', price: [0.1, 0.5, 0.01] },
  ];

  class AnthropicProvider {
    constructor(settings, key) {
      this.settings = settings;
      this.model = settings.model || CLAUDE_MODELS[0].id;
      // The key is the user's own and only ever goes from this device to Anthropic.
      this.client = new window.Anthropic({ apiKey: key, dangerouslyAllowBrowser: true, maxRetries: 2 });
      this.errors = window.Anthropic;
    }

    // 5 minutes (default) or 1 hour. Both cache points use the same TTL, as the API
    // requires longer-lived entries to come before shorter-lived ones.
    cacheControl() {
      return this.settings.cacheTtl === '1h' ? { type: 'ephemeral', ttl: '1h' } : { type: 'ephemeral' };
    }

    documentBlock(lecture) {
      const common = { title: lecture.title, citations: { enabled: true }, cache_control: this.cacheControl() };
      if (lecture.mode === 'pdf') {
        return { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: lecture.pdfBase64 }, ...common };
      }
      // One content block per page: a citation's block index is the page number - 1.
      const content = lecture.pages.map((t, i) => ({ type: 'text', text: `[Page ${i + 1}]\n${t.trim() || '(no text on this page)'}` }));
      return { type: 'document', source: { type: 'content', content }, ...common };
    }

    userContent(q, lecture, first) {
      const content = [];
      if (first) content.push(this.documentBlock(lecture));
      const img = q.image && dataUrlParts(q.image);
      if (img) content.push({ type: 'image', source: { type: 'base64', media_type: img.mediaType, data: img.data } });
      content.push({ type: 'text', text: questionText(q) });
      return content;
    }

    // Earlier turns are replayed exactly as they were sent and received, so the cached
    // prefix (document + history) matches byte for byte. Stored turns hold a small
    // marker instead of the (large) document, which is put back here.
    buildMessages(req) {
      const doc = this.documentBlock(req.lecture);
      const restore = (m) => (Array.isArray(m.content) && m.content.some((b) => b.type === DOC_MARK)
        ? { ...m, content: m.content.map((b) => (b.type === DOC_MARK ? doc : b)) } : m);
      const msgs = [];
      let hasDoc = false;
      for (const m of req.history) {
        if (m.raw && m.rawFor === 'anthropic') {
          for (const r of m.raw) {
            if (Array.isArray(r.content) && r.content.some((b) => b.type === DOC_MARK)) hasDoc = true;
            msgs.push(restore(r));
          }
        } else msgs.push({ role: m.role, content: m.text || '…' });
      }
      // A thread started with another provider: give Claude the lecture up front.
      if (!hasDoc && msgs.length) msgs.unshift({ role: 'user', content: [doc, { type: 'text', text: 'Here is the lecture.' }] }, { role: 'assistant', content: 'Thanks, I have the lecture.' });
      const user = { role: 'user', content: this.userContent(req.question, req.lecture, !hasDoc && !msgs.length) };
      msgs.push(user);
      const stored = { role: 'user', content: user.content.map((b) => (b.type === 'document' ? { type: DOC_MARK } : b)) };
      return { msgs, user, stored };
    }

    params(messages) {
      const p = {
        model: this.model,
        max_tokens: 64000,
        system: SYSTEM,
        tools: TOOL_DEFS.map((t) => ({ name: t.name, description: t.description, input_schema: t.schema, strict: true })),
        tool_choice: { type: 'auto' },
        output_config: { effort: this.settings.effort === 'high' ? 'high' : 'medium' },
        cache_control: this.cacheControl(), // also cache the growing conversation
        messages,
      };
      if (!/haiku/.test(this.model)) {
        // On a policy decline, the API retries on a suitable model inside the same call.
        p.betas = ['server-side-fallback-2026-07-01'];
        p.fallbacks = 'default';
      }
      return p;
    }

    async *stream(req) {
      const { msgs, stored } = this.buildMessages(req);
      const raw = [stored];
      for (let round = 0; round < 4; round++) {
        const p = this.params(msgs);
        const api = p.betas ? this.client.beta.messages : this.client.messages;
        const s = api.stream(p, { signal: req.signal });
        const blocks = {};
        let pending = [];
        for await (const ev of s) {
          if (ev.type === 'content_block_start') {
            blocks[ev.index] = ev.content_block.type;
            pending = [];
          } else if (ev.type === 'content_block_delta') {
            if (ev.delta.type === 'text_delta') yield { type: 'text', text: ev.delta.text };
            else if (ev.delta.type === 'citations_delta') pending.push(ev.delta.citation);
          } else if (ev.type === 'content_block_stop' && blocks[ev.index] === 'text' && pending.length) {
            for (const c of pending) {
              const page = c.type === 'page_location' ? c.start_page_number
                : c.type === 'content_block_location' ? c.start_block_index + 1 : null;
              if (page) yield { type: 'cite', page, quote: (c.cited_text || '').replace(/^\[Page \d+\]\s*/, '').trim() };
            }
            pending = [];
          }
        }
        const msg = await s.finalMessage();
        yield { type: 'usage', usage: msg.usage, model: msg.model };
        // Keep only what the API accepts back (thinking blocks included, unchanged).
        const content = msg.content.filter((b) => b.type !== 'fallback');
        const assistant = { role: 'assistant', content };
        msgs.push(assistant);
        raw.push(assistant);
        const uses = content.filter((b) => b.type === 'tool_use');
        for (const u of uses) yield { type: 'tool', name: u.name, input: u.input };
        if (msg.stop_reason !== 'tool_use' || !uses.length) {
          yield { type: 'done', raw, rawFor: 'anthropic', stop: msg.stop_reason, details: msg.stop_details };
          return;
        }
        // The previews are shown; let Claude finish its answer.
        const results = { role: 'user', content: uses.map((u) => ({ type: 'tool_result', tool_use_id: u.id, content: TOOL_RESULT })) };
        msgs.push(results);
        raw.push(results);
        yield { type: 'text', text: '\n\n' };
      }
      yield { type: 'done', raw, rawFor: 'anthropic', stop: 'end_turn' };
    }

    async countTokens(req) {
      const { msgs } = this.buildMessages(req);
      const p = this.params(msgs);
      const r = await this.client.messages.countTokens({ model: p.model, system: p.system, tools: p.tools, messages: p.messages });
      return r.input_tokens;
    }

    async test() {
      await this.client.models.retrieve(this.model);
    }

    cost(usage, model) {
      const m = CLAUDE_MODELS.find((x) => (model || '').startsWith(x.id)) || CLAUDE_MODELS.find((x) => x.id === this.model);
      if (!m || !usage) return null;
      const [inp, out, read] = m.price;
      // Cache writes cost 1.25× input for 5 minutes and 2× for 1 hour. The API reports
      // both separately; older responses only give the total.
      const split = usage.cache_creation || {};
      const w5 = split.ephemeral_5m_input_tokens, w1h = split.ephemeral_1h_input_tokens;
      const writeCost = (w5 != null || w1h != null)
        ? (w5 || 0) * inp * 1.25 + (w1h || 0) * inp * 2
        : (usage.cache_creation_input_tokens || 0) * inp * (this.settings.cacheTtl === '1h' ? 2 : 1.25);
      return ((usage.input_tokens || 0) * inp + writeCost
        + (usage.cache_read_input_tokens || 0) * read + (usage.output_tokens || 0) * out) / 1e6;
    }
  }

  // ------------------------------------------------------------------ OpenAI-compatible
  const OPENAI_PRESETS = [
    { id: 'openai', label: 'OpenAI', baseURL: 'https://api.openai.com/v1', model: 'gpt-5-mini' },
    { id: 'openrouter', label: 'OpenRouter', baseURL: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-5.5' },
    { id: 'ollama', label: 'Ollama (on this computer)', baseURL: 'http://localhost:11434/v1', model: 'llama3.2' },
    { id: 'custom', label: 'Other (custom URL)', baseURL: '', model: '' },
  ];
  const CITE_HINT = 'When you use the slides, cite the page right after the sentence like [p. 7] or [pp. 7-8].';

  class OpenAICompatProvider {
    constructor(settings, key) {
      this.settings = settings;
      this.model = settings.model;
      this.client = new window.OpenAI({
        apiKey: key || 'none',
        baseURL: settings.baseURL || OPENAI_PRESETS[0].baseURL,
        dangerouslyAllowBrowser: true,
        maxRetries: 2,
      });
      this.errors = window.OpenAI;
    }

    lectureText(lecture) {
      return `<lecture title="${lecture.title.replace(/"/g, "'")}">\n`
        + lecture.pages.map((t, i) => `<page n="${i + 1}">\n${t.trim()}\n</page>`).join('\n') + '\n</lecture>';
    }

    buildMessages(req) {
      const msgs = [{ role: 'system', content: SYSTEM + '\n\n' + CITE_HINT + '\n\n' + this.lectureText(req.lecture) }];
      for (const m of req.history) {
        if (m.raw && m.rawFor === 'openai') msgs.push(...m.raw);
        else msgs.push({ role: m.role, content: m.text || '…' });
      }
      const text = questionText(req.question);
      const img = req.question.image;
      const user = { role: 'user', content: img ? [{ type: 'text', text }, { type: 'image_url', image_url: { url: img } }] : text };
      msgs.push(user);
      return { msgs, user };
    }

    async *stream(req) {
      const { msgs, user } = this.buildMessages(req);
      const raw = [user];
      const tools = TOOL_DEFS.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } }));
      for (let round = 0; round < 4; round++) {
        const s = await this.client.chat.completions.create({
          model: this.model,
          messages: msgs,
          tools,
          stream: true,
          stream_options: { include_usage: true },
        }, { signal: req.signal });
        let text = '';
        let finish = null;
        const calls = [];
        let usage = null;
        for await (const chunk of s) {
          if (chunk.usage) usage = chunk.usage;
          const ch = chunk.choices && chunk.choices[0];
          if (!ch) continue;
          const d = ch.delta || {};
          if (d.content) { text += d.content; yield { type: 'text', text: d.content }; }
          for (const tc of d.tool_calls || []) {
            const c = calls[tc.index] || (calls[tc.index] = { id: '', name: '', args: '' });
            if (tc.id) c.id = tc.id;
            if (tc.function && tc.function.name) c.name += tc.function.name;
            if (tc.function && tc.function.arguments) c.args += tc.function.arguments;
          }
          if (ch.finish_reason) finish = ch.finish_reason;
        }
        if (usage) yield { type: 'usage', usage: { input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens, cache_read_input_tokens: (usage.prompt_tokens_details || {}).cached_tokens || 0 } };
        const valid = calls.filter(Boolean);
        const assistant = { role: 'assistant', content: text || null };
        if (valid.length) assistant.tool_calls = valid.map((c, i) => ({ id: c.id || 'call_' + i, type: 'function', function: { name: c.name, arguments: c.args } }));
        msgs.push(assistant);
        raw.push(assistant);
        for (const c of valid) {
          let input = null;
          try { input = JSON.parse(c.args || '{}'); } catch (_) { /* incomplete tool input: skip it */ }
          if (input) yield { type: 'tool', name: c.name, input };
        }
        if (!valid.length) {
          yield { type: 'done', raw, rawFor: 'openai', stop: finish === 'length' ? 'max_tokens' : 'end_turn' };
          return;
        }
        for (const t of assistant.tool_calls) {
          const r = { role: 'tool', tool_call_id: t.id, content: TOOL_RESULT };
          msgs.push(r);
          raw.push(r);
        }
        yield { type: 'text', text: '\n\n' };
      }
      yield { type: 'done', raw, rawFor: 'openai', stop: 'end_turn' };
    }

    async countTokens(req) {
      const { msgs } = this.buildMessages(req);
      return Math.round(JSON.stringify(msgs).length / 4);
    }

    async test() {
      await this.client.models.list();
    }

    cost() { return null; }
  }

  // ------------------------------------------------------------------ Gemini (Google)
  // Uses the official @google/genai SDK. Gemini reads PDFs itself (text and images),
  // but has no page citations, so it cites like the OpenAI-compatible path: [p. 7].
  // Join neighbouring turns of the same role (e.g. after a reply was stopped before
  // its first word), since Gemini expects user and model turns to alternate.
  function alternate(contents) {
    const out = [];
    for (const c of contents) {
      const prev = out[out.length - 1];
      if (prev && prev.role === c.role) out[out.length - 1] = { role: c.role, parts: [...prev.parts, ...c.parts] };
      else out.push(c);
    }
    return out;
  }

  class GeminiProvider {
    constructor(settings, key) {
      this.settings = settings;
      this.model = settings.model; // picked in AI settings from the models this key can use
      this.client = new window.GoogleGenAI({ apiKey: key });
      this.errors = { ApiError: window.GoogleGenAIError };
    }

    lectureParts(lecture) {
      if (lecture.mode === 'pdf') {
        return [{ inlineData: { mimeType: 'application/pdf', data: lecture.pdfBase64 } }, { text: `This is the lecture "${lecture.title}" (${lecture.numPages} pages).` }];
      }
      return lecture.pages.map((t, i) => ({ text: `<page n="${i + 1}">\n${t.trim()}\n</page>` }));
    }

    // Same idea as Claude: saved turns hold a marker instead of the large lecture.
    buildContents(req) {
      const lecture = this.lectureParts(req.lecture);
      const contents = [];
      let hasDoc = false;
      for (const m of req.history) {
        if (m.raw && m.rawFor === 'gemini') {
          for (const c of m.raw) {
            if (c.parts.some((p) => p[DOC_MARK])) {
              hasDoc = true;
              contents.push({ role: c.role, parts: c.parts.flatMap((p) => (p[DOC_MARK] ? lecture : [p])) });
            } else contents.push(c);
          }
        } else contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.text || '…' }] });
      }
      if (!hasDoc && contents.length) contents.unshift({ role: 'user', parts: [...lecture, { text: 'Here is the lecture.' }] }, { role: 'model', parts: [{ text: 'Thanks, I have the lecture.' }] });
      const parts = [];
      const first = !hasDoc && !contents.length;
      const q = req.question;
      const img = q.image && dataUrlParts(q.image);
      if (img) parts.push({ inlineData: { mimeType: img.mediaType, data: img.data } });
      parts.push({ text: questionText(q, CITE_HINT) });
      const user = { role: 'user', parts: first ? [...lecture, ...parts] : parts };
      contents.push(user);
      const stored = { role: 'user', parts: first ? [{ [DOC_MARK]: true }, ...parts] : parts };
      return { contents, stored };
    }

    config(signal) {
      return {
        systemInstruction: SYSTEM + '\n\n' + CITE_HINT,
        tools: [{ functionDeclarations: TOOL_DEFS.map((t) => ({ name: t.name, description: t.description, parametersJsonSchema: t.schema })) }],
        abortSignal: signal,
      };
    }

    async *stream(req) {
      const { contents, stored } = this.buildContents(req);
      const raw = [stored];
      for (let round = 0; round < 4; round++) {
        const s = await this.client.models.generateContentStream({ model: this.model, contents: alternate(contents), config: this.config(req.signal) });
        const parts = [];
        let usage = null;
        let finish = null;
        for await (const chunk of s) {
          if (chunk.usageMetadata) usage = chunk.usageMetadata;
          const cand = chunk.candidates && chunk.candidates[0];
          if (!cand) continue;
          if (cand.finishReason) finish = cand.finishReason;
          for (const p of (cand.content && cand.content.parts) || []) {
            // Keep parts exactly as sent (thought signatures must go back unchanged),
            // only joining plain text pieces.
            const prev = parts[parts.length - 1];
            const plainText = (x) => x && typeof x.text === 'string' && Object.keys(x).length === 1;
            if (plainText(p) && plainText(prev)) prev.text += p.text;
            else parts.push({ ...p });
            if (typeof p.text === 'string' && !p.thought && p.text) yield { type: 'text', text: p.text };
          }
        }
        if (usage) {
          yield {
            type: 'usage',
            usage: {
              input_tokens: (usage.promptTokenCount || 0) - (usage.cachedContentTokenCount || 0),
              cache_read_input_tokens: usage.cachedContentTokenCount || 0,
              output_tokens: (usage.candidatesTokenCount || 0) + (usage.thoughtsTokenCount || 0),
            },
          };
        }
        const model = { role: 'model', parts: parts.length ? parts : [{ text: '' }] };
        contents.push(model);
        raw.push(model);
        const calls = parts.filter((p) => p.functionCall);
        for (const c of calls) yield { type: 'tool', name: c.functionCall.name, input: c.functionCall.args || {} };
        if (!calls.length) {
          const stop = finish === 'MAX_TOKENS' ? 'max_tokens'
            : ['SAFETY', 'PROHIBITED_CONTENT', 'BLOCKLIST', 'SPII', 'RECITATION'].includes(finish) ? 'refusal' : 'end_turn';
          yield { type: 'done', raw, rawFor: 'gemini', stop };
          return;
        }
        const results = {
          role: 'user',
          parts: calls.map((c) => ({ functionResponse: { ...(c.functionCall.id ? { id: c.functionCall.id } : {}), name: c.functionCall.name, response: { result: TOOL_RESULT } } })),
        };
        contents.push(results);
        raw.push(results);
        yield { type: 'text', text: '\n\n' };
      }
      yield { type: 'done', raw, rawFor: 'gemini', stop: 'end_turn' };
    }

    async countTokens(req) {
      const { contents } = this.buildContents(req);
      const r = await this.client.models.countTokens({ model: this.model, contents: alternate(contents) });
      return r.totalTokens || 0;
    }

    async test() {
      await this.client.models.get({ model: this.model });
    }

    // Models this key can use for chat, for the model picker.
    async listModels() {
      const out = [];
      const pager = await this.client.models.list({ config: { pageSize: 100 } });
      for await (const m of pager) {
        if ((m.supportedActions || []).includes('generateContent') && /gemini/i.test(m.name || '')) {
          out.push({ id: m.name.replace(/^models\//, ''), label: m.displayName || m.name });
        }
      }
      return out;
    }

    cost() { return null; }
  }

  // Short, user-facing text for an SDK error.
  function describeError(err, provider) {
    const E = (provider && provider.errors) || {};
    const is = (name) => E[name] && err instanceof E[name];
    if (is('APIUserAbortError') || (err && err.name === 'AbortError')) return { abort: true, text: 'Stopped.' };
    if (is('ApiError')) return describeStatus(err); // Gemini
    if (is('AuthenticationError')) return { key: true, text: 'The API key was not accepted. Check it in AI settings.' };
    if (is('PermissionDeniedError')) return { key: true, text: 'This key is not allowed to use that model. Pick another model in AI settings.' };
    if (is('NotFoundError')) return { text: 'The model was not found. Check the model name in AI settings.' };
    if (is('RateLimitError')) return { text: 'Rate limited by the provider. Wait a moment and try again.' };
    if (is('BadRequestError')) {
      const m = String(err.message || '');
      if (/too large|too long|exceed|maximum|pages/i.test(m)) return { tooLarge: true, text: 'The lecture is too large to send as slides. Switching to text only.' };
      return { text: 'The request was rejected: ' + m.slice(0, 200) };
    }
    if (is('APIConnectionError')) {
      return { text: navigator.onLine === false ? 'You are offline. AI answers need an internet connection.' : 'Could not reach the AI provider. Check your connection (and, for a local server, that it allows requests from this page).' };
    }
    if (is('InternalServerError')) return { text: 'The AI provider had a problem. Try again in a moment.' };
    if (err instanceof TypeError && /fetch/i.test(err.message || '')) {
      return { text: navigator.onLine === false ? 'You are offline. AI answers need an internet connection.' : 'Could not reach the AI provider. Check your connection.' };
    }
    return { text: 'Something went wrong: ' + String((err && err.message) || err).slice(0, 200) };
  }

  // Errors that only carry an HTTP status (the Gemini SDK).
  function describeStatus(err) {
    const m = String(err.message || '');
    const s = err.status;
    // A wrong Gemini key comes back as 400 "API key not valid", not 401.
    if (s === 401 || /api key not valid|api_key_invalid|invalid api key/i.test(m)) return { key: true, text: 'The API key was not accepted. Check it in AI settings.' };
    if (s === 403) return { key: true, text: 'This key is not allowed to use that model (or the API is not enabled for it). Check AI settings.' };
    if (s === 404) return { text: 'The model was not found. Check the model name in AI settings.' };
    if (s === 429) return { text: 'Rate limited or out of quota. Wait a moment and try again.' };
    if (s === 400 || s === 413) {
      if (/too large|too long|exceed|maximum|payload|pages/i.test(m)) return { tooLarge: true, text: 'The lecture is too large to send as slides. Switching to text only.' };
      return { text: 'The request was rejected: ' + m.slice(0, 200) };
    }
    if (s >= 500) return { text: 'The AI provider had a problem. Try again in a moment.' };
    return { text: 'Something went wrong: ' + m.slice(0, 200) };
  }

  const PROVIDERS = {
    anthropic: { Cls: AnthropicProvider, script: 'vendor/anthropic-sdk.js', global: 'Anthropic', rawFor: 'anthropic', pdf: { maxBytes: 30e6, maxPages: 600 } },
    openai: { Cls: OpenAICompatProvider, script: 'vendor/openai-sdk.js', global: 'OpenAI', rawFor: 'openai', pdf: null },
    // Inline requests to Gemini are kept under ~20 MB; Gemini reads up to 1,000 PDF pages.
    gemini: { Cls: GeminiProvider, script: 'vendor/google-genai-sdk.js', global: 'GoogleGenAI', rawFor: 'gemini', pdf: { maxBytes: 19e6, maxPages: 1000 } },
  };
  const info = (settings) => PROVIDERS[settings.provider] || PROVIDERS.anthropic;

  window.UNIPDF_AI_PROVIDERS = {
    CLAUDE_MODELS,
    OPENAI_PRESETS,
    info,
    create(settings, key) { return new (info(settings).Cls)(settings, key); },
    script: (settings) => info(settings).script,
    loaded: (settings) => !!window[info(settings).global],
    describeError,
  };
})();
