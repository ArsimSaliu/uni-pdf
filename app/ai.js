/* uni-pdf "Ask AI": chat with the open lecture using your own API key.
 * Loaded on demand by app.js, which passes a small host API to init().
 * Nothing is sent anywhere until the student has set up a provider and asks a question. */
(() => {
  'use strict';

  let H = null; // host API from app.js
  let P = null; // window.UNIPDF_AI_PROVIDERS
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  // ------------------------------------------------------------------ settings + key
  const DEFAULTS = {
    provider: 'anthropic', // 'anthropic' | 'gemini' | 'openai'
    model: 'claude-opus-5-5',
    preset: 'openai',
    baseURL: '',
    oaModel: '',
    gemModel: '', // picked from the models the Gemini key can use
    mode: 'pdf', // Claude and Gemini: 'pdf' (slides as images + text) | 'text'
    effort: 'medium',
    cacheTtl: '5m', // Claude: how long the lecture stays in the prompt cache ('5m' | '1h')
    notes: true, // share the student's own notes with the AI
    remember: true,
    ready: false, // set once the student saved the setup (and saw the privacy notice)
  };
  let settings = { ...DEFAULTS };
  try { Object.assign(settings, JSON.parse(localStorage.getItem('aiSettings') || '{}')); } catch (_) { /* ignore */ }
  const saveSettings = () => { try { localStorage.setItem('aiSettings', JSON.stringify(settings)); } catch (_) { /* ignore */ } };

  // The key never goes into IndexedDB, exports or backups. With "remember" off it only lives in memory.
  const memKeys = {};
  function getKey(provider = settings.provider) {
    if (memKeys[provider]) return memKeys[provider];
    try { return localStorage.getItem('aiKey.' + provider) || ''; } catch (_) { return ''; }
  }
  function setKey(provider, key, remember) {
    memKeys[provider] = key;
    try {
      if (remember && key) localStorage.setItem('aiKey.' + provider, key);
      else localStorage.removeItem('aiKey.' + provider);
    } catch (_) { /* ignore */ }
  }
  const needsKey = (s) => !(s.provider === 'openai' && /localhost|127\.0\.0\.1|\[::1\]/.test(s.baseURL || ''));
  const configured = () => settings.ready && (getKey() || !needsKey(settings));
  const modelOf = (s) => (s.provider === 'openai' ? s.oaModel : s.provider === 'gemini' ? s.gemModel : s.model);
  const forProvider = (s) => ({ ...s, model: modelOf(s) });
  const providerSettings = () => forProvider(settings);
  // Claude and Gemini can read the PDF itself; OpenAI-compatible services get the text.
  const readsPdf = (s) => !!P.info(s).pdf && s.mode === 'pdf';
  const modelLabel = () => (settings.provider === 'anthropic'
    ? (P.CLAUDE_MODELS.find((m) => m.id === settings.model) || {}).label || settings.model
    : modelOf(settings));

  async function loadSdk(s) {
    if (!P.loaded(s)) await H.loadScript(P.script(s));
  }
  // A provider-shaped object for describeError, for errors raised outside a provider.
  const errorsFor = (s) => ({ errors: s.provider === 'gemini' ? { ApiError: window.GoogleGenAIError } : s.provider === 'openai' ? window.OpenAI : window.Anthropic });
  async function geminiModels(s, key) {
    const tmp = { ...s, provider: 'gemini' };
    await loadSdk(tmp);
    return P.create({ ...tmp, model: s.gemModel || '' }, key).listModels();
  }
  async function makeProvider() {
    await loadSdk(settings);
    return P.create(providerSettings(), getKey());
  }

  // ------------------------------------------------------------------ state
  const st = {
    docId: null,
    threads: [],
    thread: null,
    busy: false,
    abort: null,
    view: 'chat', // 'chat' | 'setup'
    ctx: null, // {quote:{page,text,rects}} | {annot} attached to the next question
    lecture: null, // cached lecture payload for the open doc
    lectureMode: null,
  };

  const newThread = () => ({ id: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), docId: st.docId, title: 'New chat', createdAt: Date.now(), updatedAt: Date.now(), messages: [] });
  const persist = (t = st.thread) => {
    if (!t || !t.messages.length) return Promise.resolve();
    t.updatedAt = Date.now();
    if (!st.threads.includes(t)) st.threads.unshift(t);
    return H.DB.put('chats', t).catch((err) => console.warn('Could not save the chat', err));
  };

  async function loadDoc() {
    const id = H.S.doc.id;
    if (st.docId === id) return;
    if (st.abort) st.abort.abort();
    st.docId = id;
    st.lecture = null;
    st.ctx = null;
    st.threads = (await H.DB.chatsFor(id)).sort((a, b) => b.updatedAt - a.updatedAt);
    st.thread = st.threads[0] || newThread();
  }

  // ------------------------------------------------------------------ small DOM helpers
  function h(tag, cls, ...kids) {
    const n = H.el(tag, cls);
    for (const k of kids) if (k != null && k !== false) n.append(typeof k === 'string' ? document.createTextNode(k) : k);
    return n;
  }
  function btn(cls, iconName, label, onClick, title) {
    const b = h('button', 'btn ' + cls);
    b.type = 'button';
    if (iconName) b.append(H.icon(iconName));
    if (label) b.append(h('span', null, label));
    if (title) { b.title = title; if (!label) b.setAttribute('aria-label', title); }
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  const fmtTok = (n) => (n >= 1000 ? (n / 1000).toFixed(n >= 1e5 ? 0 : 1) + 'k' : String(n || 0));
  const fmtUsd = (x) => (x < 0.01 ? '< $0.01' : '$' + x.toFixed(x < 1 ? 3 : 2));

  // ------------------------------------------------------------------ safe Markdown
  // Builds DOM nodes (never innerHTML), so nothing the model writes can run as code.
  function inline(text, parent, onCite) {
    const re = /(`[^`\n]+`)|(\*\*[^*\n]+\*\*)|(__[^_\n]+__)|(\*[^*\s\n][^*\n]*\*)|(\[(?:pp?\.|pages?|S\.|Seite)\s*\d+(?:\s*[-–,]\s*\d+)*\])|(\[[^\]\n]+\]\(https?:\/\/[^)\s]+\))/g;
    let i = 0;
    let m;
    while ((m = re.exec(text))) {
      if (m.index > i) parent.append(text.slice(i, m.index));
      const t = m[0];
      if (m[1]) parent.append(h('code', null, t.slice(1, -1)));
      else if (m[2] || m[3]) { const b = h('strong'); inline(t.slice(2, -2), b, onCite); parent.append(b); }
      else if (m[4]) { const e = h('em'); inline(t.slice(1, -1), e, onCite); parent.append(e); }
      else if (m[5]) {
        const nums = t.match(/\d+/g).map(Number);
        const pages = /[-–]/.test(t) && nums.length === 2 ? [nums[0]] : nums;
        for (const n of pages) {
          const c = h('button', 'ai-cite', 'p. ' + n);
          c.type = 'button';
          c.title = 'Show page ' + n;
          c.addEventListener('click', () => onCite(n));
          parent.append(c);
        }
      } else if (m[6]) {
        const mm = /^\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)$/.exec(t);
        const a = h('a', null, mm[1]);
        a.href = mm[2];
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        parent.append(a);
      }
      i = m.index + t.length;
    }
    if (i < text.length) parent.append(text.slice(i));
  }

  function markdown(md, onCite) {
    const root = document.createDocumentFragment();
    // "PCB [p. 2]." rather than "PCB [p. 2] ." when a citation ended a text block.
    md = md.replace(/((?:\s*\[pp?\. [\d–-]+\])+)\s*([.,;:!?])/g, '$2$1');
    const lines = md.replace(/\r/g, '').split('\n');
    let para = [];
    let list = null;
    const flush = () => {
      if (para.length) { const p = h('p'); inline(para.join(' '), p, onCite); root.append(p); para = []; }
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        flush(); list = null;
        const code = [];
        while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
        root.append(h('pre', null, h('code', null, code.join('\n'))));
        continue;
      }
      const hd = /^(#{1,4})\s+(.*)$/.exec(line);
      const ul = /^\s*[-*+•]\s+(.*)$/.exec(line);
      const ol = /^\s*(\d+)[.)]\s+(.*)$/.exec(line);
      const bq = /^>\s?(.*)$/.exec(line);
      if (!line.trim()) { flush(); list = null; continue; }
      if (/^\s*(---|\*\*\*)\s*$/.test(line)) { flush(); list = null; root.append(h('hr')); continue; }
      if (hd) { flush(); list = null; const e = h('h4'); inline(hd[2], e, onCite); root.append(e); continue; }
      if (ul || ol) {
        flush();
        const tag = ul ? 'ul' : 'ol';
        if (!list || list.tagName.toLowerCase() !== tag) { list = h(tag); root.append(list); }
        const li = h('li');
        inline((ul || ol)[ul ? 1 : 2], li, onCite);
        list.append(li);
        continue;
      }
      if (bq) { flush(); list = null; const q = h('blockquote'); inline(bq[1], q, onCite); root.append(q); continue; }
      if (list && /^\s{2,}\S/.test(line)) { inline(' ' + line.trim(), list.lastChild, onCite); continue; }
      list = null;
      para.push(line.trim());
    }
    flush();
    return root;
  }

  // Text for saving into a note: Markdown markers removed, citations kept as "(p. 3)".
  function plain(md) {
    return md
      .replace(/```[a-z]*\n?/g, '')
      .replace(/\*\*([^*]+)\*\*/g, '$1').replace(/__([^_]+)__/g, '$1')
      .replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1$2')
      .replace(/`([^`]+)`/g, '$1')
      .replace(/^#{1,4}\s+/gm, '')
      .replace(/\[(pp?\.\s*[\d\s,–-]+)\]/g, '($1)')
      .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  // ------------------------------------------------------------------ rendering
  const root = () => $('#aiRoot');

  function render() {
    const r = root();
    if (!r) return;
    r.textContent = '';
    if (st.view === 'setup' || !configured()) r.append(renderSetup());
    else r.append(renderChat());
  }

  // ---- setup / settings
  function renderSetup() {
    const s = { ...settings };
    const box = h('div', 'ai-setup');
    const head = h('div', 'ai-setup-head', h('span', 'ai-hero-ic', H.icon('sparkles')), h('div', null, h('h3', null, 'Ask AI about your lecture'), h('p', 'muted small', 'Ask questions about the slides, get answers with page references, and save the good parts into your notes or as flashcards.')));
    box.append(head);

    const form = h('form', 'ai-form');
    form.addEventListener('submit', (e) => e.preventDefault());

    // provider
    const provSeg = h('div', 'seg ai-prov');
    const provs = [['anthropic', 'Claude'], ['gemini', 'Gemini'], ['openai', 'Others'], ['pro', 'Pro']];
    for (const [id, label] of provs) {
      const b = h('button', 'seg-btn' + (s.provider === id ? ' active' : ''), label);
      b.type = 'button';
      if (id === 'openai') b.title = 'OpenAI, OpenRouter, Ollama and other OpenAI-compatible services';
      if (id === 'pro') { b.disabled = true; b.title = 'uni-pdf Pro, coming soon: AI without your own key'; b.append(h('small', 'ai-soon', 'soon')); }
      b.addEventListener('click', () => { s.provider = id; draw(); });
      provSeg.append(b);
    }
    form.append(h('label', 'field-label', 'Provider'), provSeg);

    const body = h('div', 'ai-form-body');
    form.append(body);
    box.append(form);

    function field(label, input, hint) {
      const w = h('label', 'ai-field', h('span', 'field-label', label), input);
      if (hint) w.append(hint);
      return w;
    }
    function input(type, value, placeholder, onInput) {
      const i = h('input', 'ai-input');
      i.type = type;
      i.value = value || '';
      i.placeholder = placeholder || '';
      i.spellcheck = false;
      i.autocomplete = 'off';
      i.addEventListener('input', () => onInput(i.value.trim()));
      return i;
    }
    function select(options, value, onChange) {
      const sel = h('select', 'ai-input');
      for (const [v, label] of options) { const o = h('option', null, label); o.value = v; if (v === value) o.selected = true; sel.append(o); }
      sel.addEventListener('change', () => onChange(sel.value));
      return sel;
    }
    function check(label, value, onChange, hint) {
      const c = h('input');
      c.type = 'checkbox';
      c.checked = !!value;
      c.addEventListener('change', () => onChange(c.checked));
      const l = h('label', 'ai-check', c, h('span', null, label));
      if (hint) l.append(h('small', 'muted', hint));
      return l;
    }

    let key = getKey(s.provider);
    function draw() {
      body.textContent = '';
      $$('.seg-btn', provSeg).forEach((b, i) => b.classList.toggle('active', provs[i][0] === s.provider));
      key = getKey(s.provider);
      const keyLink = (url, text) => { const a = h('a', null, text); a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer'; return a; };
      if (s.provider === 'anthropic') {
        body.append(field('API key', input('password', key, 'sk-ant-…', (v) => { key = v; }),
          h('small', 'muted', 'Create one in the ', keyLink('https://platform.claude.com/', 'Claude Console'), '. Tip: set a monthly spend limit there.')));
        body.append(field('Model', select(P.CLAUDE_MODELS.map((m) => [m.id, `${m.label} · ${m.hint}`]), s.model, (v) => { s.model = v; })));
        body.append(field('What the AI reads', select([['pdf', 'The slides themselves (best for diagrams and formulas)'], ['text', 'Only the slide text (cheaper)']], s.mode, (v) => { s.mode = v; })));
        body.append(field('Answers', select([['medium', 'Balanced'], ['high', 'Think longer (slower, more thorough)']], s.effort, (v) => { s.effort = v; })));
        body.append(field('Keep the lecture cached for', select([['5m', '5 minutes (cheapest for back-to-back questions)'], ['1h', '1 hour (better if you pause between questions)']], s.cacheTtl, (v) => { s.cacheTtl = v; }),
          h('small', 'muted', 'Follow-up questions read the cached lecture at about a tenth of the price. Putting it in the cache costs 1.25× the normal price for 5 minutes, or 2× for 1 hour. Each question restarts the timer.')));
      } else if (s.provider === 'gemini') {
        body.append(field('API key', input('password', key, 'AIza…', (v) => { key = v; }),
          h('small', 'muted', 'Create one in ', keyLink('https://aistudio.google.com/apikey', 'Google AI Studio'), '.')));
        const list = h('datalist');
        list.id = 'aiGemModels';
        const model = input('text', s.gemModel, 'Load your models, or type a model name', (v) => { s.gemModel = v; });
        model.setAttribute('list', list.id);
        const load = btn('soft small', null, 'Load my models', async () => {
          if (!key) { H.toast('Paste your API key first.', 3000); return; }
          load.disabled = true;
          try {
            const models = await geminiModels(s, key);
            list.textContent = '';
            for (const m of models) { const o = h('option', null, m.label); o.value = m.id; list.append(o); }
            if (!s.gemModel && models.length) {
              s.gemModel = (models.find((m) => /flash/i.test(m.id) && !/lite|image|tts|live|audio/i.test(m.id)) || models[0]).id;
              model.value = s.gemModel;
            }
            H.toast(`${H.plural(models.length, 'model')} available. Pick one from the list.`, 3000);
          } catch (err) {
            H.toast(P.describeError(err, { errors: { ApiError: window.GoogleGenAIError } }).text, 6000);
          } finally { load.disabled = false; }
        });
        body.append(field('Model', h('div', 'ai-row', model, load), list));
        body.append(field('What the AI reads', select([['pdf', 'The slides themselves (best for diagrams and formulas)'], ['text', 'Only the slide text (fewer tokens)']], s.mode, (v) => { s.mode = v; })));
      } else {
        const url = input('url', s.baseURL, 'https://…/v1', (v) => { s.baseURL = v; });
        const model = input('text', s.oaModel, 'model name', (v) => { s.oaModel = v; });
        body.append(field('Service', select(P.OPENAI_PRESETS.map((p) => [p.id, p.label]), s.preset, (v) => {
          s.preset = v;
          const p = P.OPENAI_PRESETS.find((x) => x.id === v);
          if (p.baseURL) { s.baseURL = p.baseURL; url.value = p.baseURL; }
          if (p.model) { s.oaModel = p.model; model.value = p.model; }
        })));
        if (!s.baseURL) { const p = P.OPENAI_PRESETS.find((x) => x.id === s.preset) || P.OPENAI_PRESETS[0]; s.baseURL = p.baseURL; s.oaModel = s.oaModel || p.model; url.value = s.baseURL; model.value = s.oaModel; }
        body.append(field('Base URL', url, h('small', 'muted', 'For Ollama, start it with OLLAMA_ORIGINS="*" so this page may talk to it.')));
        body.append(field('API key', input('password', key, 'not needed for a local server', (v) => { key = v; })));
        body.append(field('Model', model, h('small', 'muted', 'The AI reads the slide text. Page references work with most models.')));
      }
      body.append(check('Share my notes for this lecture with the AI', s.notes, (v) => { s.notes = v; }, 'So it knows what you highlighted, flagged and wrote.'));
      body.append(check('Remember the key on this device', s.remember, (v) => { s.remember = v; }, 'Otherwise you enter it again after closing the app.'));

      const where = s.provider === 'anthropic' ? 'Anthropic' : s.provider === 'gemini' ? 'Google (the Gemini API)' : 'the service at the base URL above';
      body.append(h('div', 'ai-notice', H.icon('info'), h('div', null,
        h('b', null, 'What is sent, and where'),
        h('p', null, `When you ask a question, this lecture (${readsPdf(s) ? 'the PDF' : 'the text of its slides'})${s.notes ? ', your notes for it' : ''} and your question go straight from this browser to ${where}, using your key${s.provider === 'gemini' ? '' : ' and billed to your account'}. uni-pdf has no server and never sees them. Nothing is sent until you ask something.`),
        s.provider === 'gemini' ? h('p', null, h('b', null, 'Free Gemini keys: '), 'outside the EU/EEA, Switzerland and the UK, Google may use what you send on its free tier to improve its products, and people at Google may review it. Keys from a Google Cloud project with billing, and all users in the EU/EEA, Switzerland and the UK, get the paid-tier terms, where this does not happen. ', keyLink('https://aistudio.google.com/docs/terms', 'Gemini API terms')) : null,
      )));

      const actions = h('div', 'ai-form-actions');
      const test = btn('soft small', null, 'Test connection', async () => {
        test.disabled = true;
        const old = test.lastChild.textContent;
        test.lastChild.textContent = 'Testing…';
        try {
          const tmp = forProvider({ ...settings, ...s });
          await loadSdk(tmp);
          if (tmp.provider === 'gemini' && !tmp.model) {
            await geminiModels(tmp, key);
            H.toast('The key works. Now load your models and pick one.', 4000);
            return;
          }
          await P.create(tmp, key).test();
          H.toast('Connected. The key works.', 3000);
        } catch (err) {
          H.toast(P.describeError(err, errorsFor(s)).text, 6000);
        } finally {
          test.disabled = false;
          test.lastChild.textContent = old;
        }
      });
      const save = btn('primary small', 'check', settings.ready ? 'Save' : 'Save and start', () => {
        if (!key && needsKey(s)) { H.toast('Paste your API key first.', 3000); return; }
        if (s.provider === 'openai' && (!s.baseURL || !s.oaModel)) { H.toast('Enter the base URL and the model name.', 3000); return; }
        if (s.provider === 'gemini' && !s.gemModel) { H.toast('Pick a model first (Load my models).', 3000); return; }
        Object.assign(settings, s, { ready: true });
        setKey(s.provider, key, s.remember);
        saveSettings();
        st.lecture = null;
        st.view = 'chat';
        render();
        focusInput();
      });
      actions.append(test, save);
      if (settings.ready) actions.prepend(btn('ghost small', null, 'Cancel', () => { st.view = 'chat'; render(); }));
      body.append(actions);

      if (settings.ready) {
        const more = h('div', 'ai-form-more');
        more.append(btn('ghost small', 'key-round', 'Forget the key', () => {
          setKey(s.provider, '', false);
          memKeys[s.provider] = '';
          H.toast('The key was removed from this device.', 3000);
          draw();
        }));
        more.append(btn('ghost small', 'x', 'Hide Ask AI', () => H.setAiOn(false)));
        body.append(more);
      }
    }
    draw();
    return box;
  }
  // ---- chat
  let msgList = null;
  let inputEl = null;
  let ctxBar = null;

  function renderChat() {
    const wrap = h('div', 'ai-chat');

    // header: thread picker, new chat, settings
    const head = h('div', 'ai-head');
    const pick = h('select', 'ai-threads');
    pick.setAttribute('aria-label', 'Conversation');
    const threads = st.threads.includes(st.thread) ? st.threads : [st.thread, ...st.threads];
    for (const t of threads) {
      const o = h('option', null, t.messages.length ? t.title : 'New chat');
      o.value = t.id;
      if (t === st.thread) o.selected = true;
      pick.append(o);
    }
    pick.addEventListener('change', () => {
      if (st.busy) return;
      st.thread = threads.find((t) => t.id === pick.value) || st.thread;
      render();
    });
    head.append(pick);
    head.append(btn('ghost small icon', 'plus', null, () => {
      if (st.busy) return;
      st.thread = newThread();
      st.ctx = null;
      render();
      focusInput();
    }, 'New chat'));
    if (st.thread.messages.length) {
      head.append(btn('ghost small icon', 'trash-2', null, async () => {
        if (st.busy) return;
        const yes = await H.ask({ title: 'Delete this chat?', body: 'Notes and flashcards you saved from it stay in your notes.', ok: 'Delete', danger: true });
        if (!yes) return;
        await H.DB.del('chats', st.thread.id);
        st.threads = st.threads.filter((t) => t !== st.thread);
        st.thread = st.threads[0] || newThread();
        render();
      }, 'Delete this chat'));
    }
    head.append(btn('ghost small icon', 'key-round', null, () => { st.view = 'setup'; render(); }, 'AI settings'));
    wrap.append(head);

    msgList = h('div', 'ai-msgs');
    msgList.setAttribute('aria-live', 'polite');
    if (!st.thread.messages.length) msgList.append(renderEmpty());
    for (let i = 0; i < st.thread.messages.length; i++) msgList.append(renderMsg(st.thread.messages[i], i));
    wrap.append(msgList);

    // composer
    const comp = h('div', 'ai-compose');
    ctxBar = h('div', 'ai-ctx');
    drawCtx();
    comp.append(ctxBar);
    inputEl = h('textarea', 'ai-input ai-q');
    inputEl.rows = 1;
    inputEl.placeholder = st.ctx ? 'Ask about the passage…' : 'Ask anything about this lecture…';
    inputEl.addEventListener('input', autosize);
    inputEl.addEventListener('focus', drawCtx); // the page may have changed since
    inputEl.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
      if (e.key === 'Escape') { if (st.busy) stop(); else inputEl.blur(); }
    });
    const send = btn('primary small icon ai-send', st.busy ? 'square' : 'send', null, () => (st.busy ? stop() : submit()), st.busy ? 'Stop (Esc)' : 'Send (Enter)');
    comp.append(h('div', 'ai-q-row', inputEl, send));
    comp.append(h('div', 'ai-foot muted', `${modelLabel()} · answers can be wrong, check them against the slides`));
    wrap.append(comp);
    requestAnimationFrame(() => { msgList.scrollTop = msgList.scrollHeight; });
    return wrap;
  }

  function autosize() {
    inputEl.style.height = 'auto';
    inputEl.style.height = Math.min(inputEl.scrollHeight + 2, 160) + 'px';
  }
  function focusInput() { requestAnimationFrame(() => inputEl && inputEl.focus()); }

  function quickActions() {
    const S = H.S;
    const p = S.currentPage;
    const flagged = (k) => Object.entries(S.doc.pageFlags || {}).filter(([, f]) => f && f[k]).map(([n]) => +n).sort((a, b) => a - b);
    const asks = flagged('ask');
    const acts = [
      ['file-text', `Explain page ${p}`, `Explain page ${p} in simple terms. What is the main idea, and how does it connect to the rest of the lecture?`],
      ['book-open', 'Summarize the lecture', 'Summarize the whole lecture as a study sheet: the main topics in order, with the key definitions, formulas and takeaways.'],
      ['graduation-cap', `Flashcards for page ${p}`, `Make flashcards from page ${p}.`],
      ['message-circle-question-mark', 'Quiz me', 'Quiz me on this lecture. Ask me one question at a time and wait for my answer. Then tell me whether I was right, explain briefly, and ask the next question.'],
      ['star', 'What matters for the exam?', `What should I focus on for the exam? Give me a prioritized checklist.${flagged('exam').length ? ` I marked these pages as exam-relevant: ${flagged('exam').join(', ')}.` : ''}`],
    ];
    if (asks.length) acts.push(['message-circle-question-mark', `Answer my questions (${asks.length})`, `I marked these pages because I had a question: ${asks.join(', ')}. My notes on those pages may contain the question. For each page, explain what I am probably stuck on, then use propose_note to offer the explanation as a note for that page.`]);
    const box = h('div', 'ai-quick');
    for (const [ic, label, prompt] of acts) {
      const c = h('button', 'chip', H.icon(ic), label);
      c.type = 'button';
      c.addEventListener('click', () => submit(prompt, label));
      box.append(c);
    }
    return box;
  }

  function renderEmpty() {
    const mode = readsPdf(settings) ? 'all slides, including diagrams' : 'the text of all slides';
    return h('div', 'ai-empty',
      h('span', 'ai-hero-ic', H.icon('sparkles')),
      h('p', null, h('b', null, 'Ask anything about “' + H.baseName(H.S.doc.name) + '”')),
      h('p', 'muted small', `The AI reads ${mode}${settings.notes ? ' and your notes' : ''}. Click a page reference in an answer to jump to it. Use Save to keep an answer in your notes.`),
      quickActions(),
    );
  }

  function drawCtx() {
    if (!ctxBar) return;
    ctxBar.textContent = '';
    const S = H.S;
    const chip = (ic, text, onX) => {
      const c = h('span', 'ai-ctx-chip', H.icon(ic), h('span', null, text));
      if (onX) {
        const x = h('button', 'ai-ctx-x', H.icon('x'));
        x.type = 'button';
        x.title = 'Remove';
        x.addEventListener('click', onX);
        c.append(x);
      }
      return c;
    };
    if (st.ctx && st.ctx.quote) ctxBar.append(chip('quote', `p. ${st.ctx.quote.page}: “${st.ctx.quote.text.slice(0, 70)}${st.ctx.quote.text.length > 70 ? '…' : ''}”`, clearCtx));
    else if (st.ctx && st.ctx.annot) {
      const a = st.ctx.annot;
      ctxBar.append(chip(a.text ? 'quote' : 'square-dashed', a.text ? `p. ${a.page}: “${a.text.slice(0, 70)}${a.text.length > 70 ? '…' : ''}”` : `The ${a.type === 'ink' ? 'drawing' : 'box'} on page ${a.page}`, clearCtx));
    }
    ctxBar.append(chip('file-text', `Page ${S.currentPage} of ${S.doc.numPages}`));
    if (settings.notes) ctxBar.append(chip('sticky-note', 'Your notes'));
  }
  function clearCtx() {
    st.ctx = null;
    drawCtx();
    if (inputEl) inputEl.placeholder = 'Ask anything about this lecture…';
  }

  // One message in the list.
  function renderMsg(m, i) {
    if (m.role === 'user') {
      const b = h('div', 'ai-msg user');
      if (m.quote) b.append(h('div', 'ai-msg-quote', `p. ${m.quote.page}: “${m.quote.text}”`));
      if (m.image) { const img = h('img', 'ai-msg-img'); img.src = m.image; img.alt = 'Area from page ' + (m.quote ? m.quote.page : ''); b.append(img); }
      b.append(h('div', 'ai-msg-text', m.label || m.text));
      return b;
    }
    const b = h('div', 'ai-msg bot');
    b.dataset.i = String(i);
    const body = h('div', 'ai-md');
    b.append(body);
    fillAssistant(b, m);
    return b;
  }

  function onCiteFor(m) {
    return (page) => {
      const c = (m.cites || []).find((x) => x.page === page);
      H.showCitation(page, c && c.quote);
    };
  }

  function fillAssistant(b, m, streaming) {
    const body = $('.ai-md', b);
    body.textContent = '';
    if (m.text) body.append(markdown(m.text, onCiteFor(m)));
    else if (streaming) body.append(h('span', 'ai-typing', h('i'), h('i'), h('i')));
    if (streaming) return;
    $$('.ai-tool, .ai-msg-foot, .ai-err', b).forEach((n) => n.remove());
    for (const t of m.tools || []) b.append(renderTool(m, t));
    if (m.error) {
      const e = h('div', 'ai-err', H.icon('info'), h('span', null, m.error));
      if (m.errorKey) e.append(btn('soft small', 'key-round', 'AI settings', () => { st.view = 'setup'; render(); }));
      b.append(e);
    }
    if (!m.text) return;
    const foot = h('div', 'ai-msg-foot');
    if (m.stopped) foot.append(h('span', 'muted', 'Stopped'));
    if (m.usage) {
      const u = m.usage;
      const inTok = (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0);
      const cost = m.cost != null ? ' · ≈ ' + fmtUsd(m.cost) : '';
      const s = h('span', 'ai-usage muted', `${fmtTok(inTok)} in · ${fmtTok(u.output_tokens)} out${cost}`);
      s.title = u.cache_read_input_tokens ? `${fmtTok(u.cache_read_input_tokens)} tokens came from the cache (about 10× cheaper)` : 'Tokens used by this answer';
      foot.append(s);
    }
    foot.append(h('span', 'grow'));
    foot.append(btn('ghost small icon', 'copy', null, async () => {
      try { await navigator.clipboard.writeText(plain(m.text)); H.toast('Copied.'); } catch (_) { H.toast('Copying is not allowed here.'); }
    }, 'Copy'));
    const save = btn('soft small', 'notebook-pen', 'Save', (e) => openSaveMenu(e.currentTarget, m));
    save.setAttribute('aria-haspopup', 'menu');
    foot.append(save);
    b.append(foot);
  }

  // ---- saving
  let openMenu = null;
  function closeMenu() { if (openMenu) { openMenu.remove(); openMenu = null; } }
  document.addEventListener('click', (e) => { if (openMenu && !openMenu.contains(e.target) && !e.target.closest('.ai-msg-foot')) closeMenu(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });

  function saved(msg, undo) {
    H.toast(msg, 6000, undo ? { label: 'Undo', run: undo } : undefined);
  }

  function openSaveMenu(anchor, m) {
    closeMenu();
    const menu = h('div', 'menu ai-save-menu');
    menu.setAttribute('role', 'menu');
    const item = (ic, title, sub, run) => {
      const b = h('button', null, H.icon(ic), h('span', null, h('b', null, title), sub ? h('small', null, sub) : null));
      b.setAttribute('role', 'menuitem');
      b.addEventListener('click', () => { closeMenu(); run(); });
      menu.append(b);
    };
    const text = plain(m.text);
    const pages = [];
    if (m.page) pages.push(m.page);
    for (const c of m.cites || []) if (!pages.includes(c.page)) pages.push(c.page);
    if (m.target && m.target.annotId) {
      item('highlighter', 'Add to the highlight’s note', `Page ${m.target.page}`, () => {
        const undo = H.setAnnotNote(m.target.annotId, text);
        if (undo) saved('Added to the highlight’s note.', undo); else H.toast('That highlight no longer exists.');
      });
    } else if (m.target && m.target.sel) {
      item('highlighter', 'Highlight the passage with this as its note', `Page ${m.target.sel.page}`, () => {
        saved('Highlighted with the answer as its note.', H.addAiHighlight(m.target.sel, text));
        m.target = null;
        persist();
      });
    }
    for (const n of pages.slice(0, 4)) {
      item('sticky-note', `Add to page ${n} notes`, n === H.S.currentPage ? 'The page you are on' : n === m.page ? 'The page you asked on' : 'Cited in the answer', () => {
        saved(`Saved to the notes of page ${n}.`, H.appendPageNote(n, text));
      });
    }
    item('book-open', 'Add to lecture notes', 'General notes for this PDF', () => saved('Saved to the lecture notes.', H.appendDocNote(text)));
    document.body.append(menu);
    const r = anchor.getBoundingClientRect();
    const mw = menu.offsetWidth;
    const mh = menu.offsetHeight;
    menu.style.position = 'fixed';
    menu.style.left = Math.max(8, Math.min(window.innerWidth - mw - 8, r.right - mw)) + 'px';
    menu.style.top = (r.top - mh - 6 > 8 ? r.top - mh - 6 : r.bottom + 6) + 'px';
    menu.hidden = false;
    openMenu = menu;
    const first = menu.querySelector('button');
    if (first) first.focus();
  }

  // Previews of what the AI proposed (nothing is saved until the student clicks).
  function renderTool(m, t) {
    if (t.name === 'propose_flashcards') return renderCards(m, t);
    if (t.name === 'propose_note') return renderNoteProposal(m, t);
    return h('div');
  }

  function renderCards(m, t) {
    const cards = (t.input && Array.isArray(t.input.cards) ? t.input.cards : [])
      .filter((c) => c && typeof c.front === 'string' && typeof c.back === 'string' && c.front.trim() && c.back.trim());
    const box = h('div', 'ai-tool ai-cards');
    box.append(h('div', 'ai-tool-head', H.icon('graduation-cap'), h('b', null, `${H.plural(cards.length, 'flashcard')} proposed`)));
    if (t.saved) {
      box.append(h('p', 'muted small', `Saved ${H.plural(t.saved, 'card')}${t.asNotes ? `, ${t.asNotes} as page notes` : ''}. They are in Study mode (S).`));
      return box;
    }
    const picks = cards.map(() => true);
    const list = h('div', 'ai-card-list');
    cards.forEach((c, k) => {
      const cb = h('input');
      cb.type = 'checkbox';
      cb.checked = true;
      cb.setAttribute('aria-label', 'Keep this card');
      const front = h('textarea', 'ai-card-front');
      front.value = c.front;
      front.rows = 1;
      const back = h('textarea', 'ai-card-back');
      back.value = c.back;
      back.rows = 2;
      front.addEventListener('input', () => { c.front = front.value; });
      back.addEventListener('input', () => { c.back = back.value; });
      const row = h('div', 'ai-card', cb, h('div', 'ai-card-body', front, back,
        h('button', 'ai-cite ai-card-where', `p. ${c.page}`)));
      $('.ai-card-where', row).addEventListener('click', () => H.showCitation(c.page, c.quote));
      $('.ai-card-where', row).title = c.quote ? `“${c.quote}”` : 'Show page';
      cb.addEventListener('change', () => { picks[k] = cb.checked; row.classList.toggle('off', !cb.checked); go.lastChild.textContent = label(); });
      list.append(row);
      requestAnimationFrame(() => { [front, back].forEach((ta) => { ta.style.height = 'auto'; ta.style.height = ta.scrollHeight + 2 + 'px'; }); });
    });
    box.append(list);
    const label = () => `Save ${H.plural(picks.filter(Boolean).length, 'card')}`;
    const go = btn('primary small', 'check', label(), async () => {
      const chosen = cards.filter((_, k) => picks[k]);
      if (!chosen.length) return;
      go.disabled = true;
      try {
        const res = await H.addAiCards(chosen, (k, n) => { go.lastChild.textContent = `Saving ${k} of ${n}…`; });
        t.saved = res.saved;
        t.asNotes = res.asNotes;
        persist();
        const b = box.closest('.ai-msg');
        if (b) fillAssistant(b, m);
        saved(res.asNotes ? `Saved ${H.plural(res.saved, 'flashcard')}. ${res.asNotes} could not be matched to the slide and went into page notes.` : `Saved ${H.plural(res.saved, 'flashcard')}. Press S to study them.`, () => {
          res.undo();
          t.saved = 0;
          persist();
          if (b) fillAssistant(b, m);
        });
      } catch (err) {
        go.disabled = false;
        go.lastChild.textContent = label();
        H.toast('Could not save the cards: ' + err.message, 5000);
      }
    });
    box.append(h('div', 'ai-tool-actions', h('small', 'muted', 'Each card highlights its quote on the slide.'), go));
    return box;
  }

  function renderNoteProposal(m, t) {
    const inp = t.input || {};
    const page = Math.round(inp.page) || 0;
    const valid = page >= 0 && page <= H.S.doc.numPages;
    const box = h('div', 'ai-tool ai-note');
    box.append(h('div', 'ai-tool-head', H.icon('sticky-note'), h('b', null, page && valid ? `Note for page ${page}` : 'Note for the lecture')));
    const md = h('div', 'ai-md');
    md.append(markdown(String(inp.text || ''), onCiteFor(m)));
    box.append(md);
    if (t.saved) { box.append(h('p', 'muted small', 'Saved to your notes.')); return box; }
    const go = btn('primary small', 'check', page && valid ? `Save to page ${page}` : 'Save to lecture notes', () => {
      const text = plain(String(inp.text || ''));
      const undo = page && valid ? H.appendPageNote(page, text) : H.appendDocNote(text);
      t.saved = true;
      persist();
      const b = box.closest('.ai-msg');
      if (b) fillAssistant(b, m);
      saved(page && valid ? `Saved to the notes of page ${page}.` : 'Saved to the lecture notes.', () => { undo(); t.saved = false; persist(); if (b) fillAssistant(b, m); });
    });
    box.append(h('div', 'ai-tool-actions', go));
    return box;
  }

  // ------------------------------------------------------------------ asking
  async function lecturePayload(mode) {
    if (st.lecture && st.lectureMode === mode) return st.lecture;
    const S = H.S;
    const lec = { title: H.baseName(S.doc.name), mode, numPages: S.doc.numPages, pages: [] };
    if (mode === 'pdf') {
      const { base64, size } = await H.getPdfBase64();
      // Requests are limited to 32 MB (base64 grows the file by a third) and 600 pages.
      const lim = P.info(settings).pdf; // per provider: request size and page limits
      if (!lim || size * 1.37 > lim.maxBytes || S.doc.numPages > lim.maxPages) {
        H.toast('This PDF is too large to send as slides, so the AI reads the slide text instead.', 5000);
        return lecturePayload('text');
      }
      lec.pdfBase64 = base64;
    } else {
      lec.pages = await H.getPageTexts();
      if (!lec.pages.some((t) => t.trim())) throw new Error('This PDF has no selectable text (it may be scanned). Switch "What the AI reads" to "The slides themselves" in AI settings.');
    }
    st.lecture = lec;
    st.lectureMode = mode;
    return lec;
  }

  // Earlier turns for the provider: its own raw messages when it wrote them (exact
  // replay keeps the prompt cache warm), plain text otherwise.
  function historyFor(rawFor) {
    const out = [];
    const ms = st.thread.messages;
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i];
      const next = ms[i + 1];
      if (m.role === 'user') {
        if (!next || next.error) { i++; continue; } // unanswered: leave out the pair
        if (next.raw && next.rawFor === rawFor) continue; // contained in the answer's raw
        out.push({ role: 'user', text: m.sent || m.text });
      } else if (m.raw && m.rawFor === rawFor) out.push({ role: 'assistant', raw: m.raw, rawFor });
      else if (m.text) out.push({ role: 'assistant', text: m.text });
    }
    return out;
  }

  function stop() { if (st.abort) st.abort.abort(); }

  function submit(preset, label) {
    if (st.busy) return;
    const text = (preset || inputEl.value).trim();
    if (!text) return;
    if (!preset) { inputEl.value = ''; autosize(); }
    ask(text, label).catch((err) => console.error(err));
  }

  async function ask(text, label) {
    if (!configured()) { st.view = 'setup'; render(); return; }
    if (navigator.onLine === false) { H.toast('You are offline. AI answers need an internet connection.', 4000); return; }
    const S = H.S;
    const thread = st.thread;
    const ctx = st.ctx;
    st.ctx = null;

    let provider;
    try { provider = await makeProvider(); } catch (err) { H.toast('Could not load the AI library: ' + err.message, 5000); return; }
    const rawFor = P.info(settings).rawFor;
    const mode = readsPdf(settings) ? 'pdf' : 'text';

    // What goes with this question.
    const q = { text, page: S.currentPage };
    const user = { role: 'user', text, label, page: S.currentPage, ts: Date.now() };
    let target = null;
    if (ctx && ctx.quote) {
      q.quote = { page: ctx.quote.page, text: ctx.quote.text };
      user.quote = q.quote;
      target = { sel: ctx.quote };
    } else if (ctx && ctx.annot) {
      const a = ctx.annot;
      if (a.text) { q.quote = { page: a.page, text: a.text }; user.quote = q.quote; }
      if (!a.text || a.type !== 'text') {
        try { q.image = await H.cropArea(a); user.image = q.image; } catch (_) { /* send without the picture */ }
        if (!a.text) q.text = `About the ${a.type === 'ink' ? 'drawing' : 'boxed area'} on page ${a.page} (picture attached):\n\n${text}`;
      }
      target = { annotId: a.id, page: a.page };
    }
    if (settings.notes) {
      const digest = H.notesDigest();
      if (digest && digest !== thread.notesSent) {
        q.notes = (thread.notesSent ? 'My notes have changed. Here they are now:\n' : 'My notes on this lecture so far:\n') + digest;
        thread.notesSent = digest;
      }
    }
    user.sent = q.text;

    const bot = { role: 'assistant', text: '', cites: [], tools: [], page: S.currentPage, target, ts: Date.now() };
    const first = !thread.messages.length;
    if (first) thread.title = (label || text).replace(/\s+/g, ' ').slice(0, 60);

    const history = historyFor(rawFor); // earlier turns only, before this question is added
    st.busy = true;
    thread.messages.push(user, bot);
    if (st.thread === thread) render();
    const el = () => (st.thread === thread && msgList ? msgList.querySelector(`.ai-msg.bot[data-i="${thread.messages.indexOf(bot)}"]`) : null);
    if (el()) fillAssistant(el(), bot, true);

    const ac = new AbortController();
    st.abort = ac;
    let frame = 0;
    const paint = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const b = el();
        if (!b) return;
        const near = msgList.scrollHeight - msgList.scrollTop - msgList.clientHeight < 120;
        fillAssistant(b, bot, true);
        if (near) msgList.scrollTop = msgList.scrollHeight;
      });
    };

    const run = async (lectureMode) => {
      const lecture = await lecturePayload(lectureMode);
      const req = { lecture, history, question: q, signal: ac.signal };
      if (first && provider.countTokens) {
        // One-time cost check for big lectures (counting tokens is free).
        let tokens = 0;
        try { tokens = await provider.countTokens(req); } catch (_) { /* estimate unavailable */ }
        const m = P.CLAUDE_MODELS.find((x) => x.id === settings.model);
        if (tokens > 150000) {
          const price = rawFor === 'anthropic' && m ? ` The first question costs about ${fmtUsd(tokens * m.price[0] * (settings.cacheTtl === '1h' ? 2 : 1.25) / 1e6)}, follow-ups about ${fmtUsd(tokens * m.price[2] / 1e6)} each.` : '';
          const ok = await H.ask({
            title: 'This lecture is large',
            body: `Sending it uses about ${fmtTok(tokens)} tokens per question.${price}`,
            ok: 'Ask anyway',
            cancel: 'Cancel',
          });
          if (!ok) throw Object.assign(new Error('cancelled'), { cancelled: true });
        }
      }
      let burst = new Set();
      for await (const ev of provider.stream(req)) {
        if (ev.type === 'text') {
          burst = new Set();
          bot.text += ev.text;
          paint();
        } else if (ev.type === 'cite') {
          bot.cites.push({ page: ev.page, quote: ev.quote });
          if (!burst.has(ev.page)) {
            burst.add(ev.page);
            bot.text = bot.text.replace(/\s*$/, (sp) => ` [p. ${ev.page}]` + (sp.includes('\n') ? sp : ''));
          }
          paint();
        } else if (ev.type === 'tool') {
          bot.tools.push({ name: ev.name, input: ev.input });
        } else if (ev.type === 'usage') {
          const u = bot.usage || { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
          for (const k of Object.keys(u)) u[k] += ev.usage[k] || 0;
          bot.usage = u;
          const c = provider.cost(ev.usage, ev.model);
          if (c != null) bot.cost = (bot.cost || 0) + c;
        } else if (ev.type === 'done') {
          bot.raw = ev.raw;
          bot.rawFor = ev.rawFor;
          bot.model = providerSettings().model;
          if (ev.stop === 'refusal') bot.error = 'The AI declined to answer this. Try rephrasing the question.';
          else if (ev.stop === 'max_tokens') bot.error = 'The answer was cut off because it got too long.';
        }
      }
    };

    try {
      try {
        await run(mode);
      } catch (err) {
        const d = P.describeError(err, provider);
        if (d.tooLarge && mode === 'pdf' && !bot.text) {
          H.toast(d.text, 4000);
          await run('text');
        } else throw err;
      }
      if (!bot.text && !bot.tools.length && !bot.error) bot.error = 'The AI returned an empty answer. Try again.';
    } catch (err) {
      if (err && err.cancelled) {
        thread.messages.splice(thread.messages.indexOf(user), 2);
      } else {
        const d = P.describeError(err, provider);
        if (d.abort) { bot.stopped = true; if (!bot.text && !bot.tools.length) bot.error = 'Stopped.'; }
        else { bot.error = d.text; bot.errorKey = !!d.key; console.warn(err); }
      }
    } finally {
      st.busy = false;
      st.abort = null;
      cancelAnimationFrame(frame);
      bot.text = bot.text.replace(/\s+$/, '');
      if (thread.messages.includes(bot) && (bot.text || bot.tools.length)) await persist(thread);
      if (st.thread === thread && st.view === 'chat') { render(); focusInput(); }
    }
  }

  // ------------------------------------------------------------------ public API
  window.UNIPDF_AI = {
    init(host) {
      H = host;
      P = window.UNIPDF_AI_PROVIDERS;
    },
    // opts: {quote}, {annot}, {action: 'summary'|'cards'}, {settings: true}
    async show(opts = {}) {
      await loadDoc();
      if (opts.settings) st.view = 'setup';
      if (opts.quote) st.ctx = { quote: opts.quote };
      if (opts.annot) st.ctx = { annot: opts.annot };
      if ((opts.quote || opts.annot) && st.thread.messages.length && !st.busy) {
        // A question about a passage starts fresh, unless the chat is new anyway.
        st.thread = newThread();
      }
      render();
      if (configured() && st.view === 'chat') {
        if (opts.action === 'summary') submit('Summarize the whole lecture as a study sheet: the main topics in order, with the key definitions, formulas and takeaways.', 'Summarize the lecture');
        else if (opts.action === 'cards') submit(`Make flashcards from page ${H.S.currentPage}.`, `Flashcards for page ${H.S.currentPage}`);
        else focusInput();
      }
    },
  };
})();
