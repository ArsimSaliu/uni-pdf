/* "Bold word starts": a reading aid that makes the first letters of every word
 * a little heavier, so the eye can glide over a slide faster (the idea popularised
 * as "bionic reading").
 *
 * It works on the page canvas itself, so the slide keeps its own fonts, colours
 * and layout. pdf.js paints text one glyph at a time with ctx.fillText(); attach()
 * patches that method on one context, groups the glyphs into words by where they
 * land on the page, and once a word is complete strokes its first letters again
 * in the same colour, which thickens them. The selectable text layer is never
 * touched, so highlights, search and area notes are positioned exactly as before.
 *
 * Text pdf.js draws as paths (Type3 fonts) or in transparency groups is left as is.
 */
'use strict';
(function () {
  // How strongly the letters are thickened: stroke width as a share of the font size.
  const STRENGTH = 0.055;

  // How many letters of a word of n letters to emphasize.
  function prefixLen(n) {
    if (n <= 0) return 0;
    if (n <= 3) return 1;
    return Math.ceil(n * 0.4);
  }

  // Embedded fonts are often remapped by pdf.js into the Private Use Area, so the
  // character drawn says nothing about the letter. Those glyphs count as letters.
  const isPua = (c) => (c >= 0xe000 && c <= 0xf8ff) || c >= 0xf0000;
  const LETTER = /^[\p{L}\p{M}]$/u;
  const DIGIT = /^\p{N}$/u;
  // 'letter' | 'digit' | 'other' (punctuation, symbols, spaces)
  function kindOf(ch) {
    const c = ch.codePointAt(0);
    if (c === undefined) return 'other';
    if (isPua(c) || LETTER.test(ch)) return 'letter';
    if (DIGIT.test(ch)) return 'digit';
    return 'other';
  }

  // The emphasized glyph indexes for a word given as an array of kinds:
  // the first letters of the word, none if the word starts with a digit (numbers,
  // "3rd", "2x") so figures and formulas stay untouched.
  function emphasis(kinds) {
    if (!kinds.length || kinds[0] !== 'letter') return [];
    const k = prefixLen(kinds.length);
    const out = [];
    for (let i = 0; i < k; i++) out.push(i);
    return out;
  }

  // Some text is painted on scratch canvases that pdf.js asks its canvas factory for
  // (transparency groups, soft masks) and then copies onto the page. Those should be
  // emphasized only when the page they belong to is. pdf.js reads the parent's
  // transform right before it asks for such a canvas, so remembering which context
  // last did that tells the factory where the new canvas belongs.
  const attached = new WeakMap(); // context -> its emphasis state
  const byCanvas = new WeakMap(); // scratch canvas -> its emphasis state
  let lastCtx = null;
  const proto = window.CanvasRenderingContext2D && CanvasRenderingContext2D.prototype;
  if (proto) {
    const getTransform = proto.getTransform;
    proto.getTransform = function () { lastCtx = this; return getTransform.call(this); };
  }

  // Passed to pdfjsLib.getDocument({ canvasFactory }).
  const canvasFactory = {
    create(width, height) {
      if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const context = canvas.getContext('2d');
      if (lastCtx && attached.has(lastCtx)) byCanvas.set(canvas, patch(context));
      return { canvas, context };
    },
    reset(cc, width, height) {
      if (!cc.canvas) throw new Error('Canvas is not specified');
      if (width <= 0 || height <= 0) throw new Error('Invalid canvas size');
      cc.canvas.width = width;
      cc.canvas.height = height;
    },
    destroy(cc) {
      if (!cc.canvas) throw new Error('Canvas is not specified');
      cc.canvas.width = 0;
      cc.canvas.height = 0;
      cc.canvas = null;
      cc.context = null;
    },
  };

  function attach(ctx) {
    const state = patch(ctx);
    return {
      // Draw the emphasis for the last word; call once rendering has finished.
      flush: state.flush,
      detach: state.detach,
    };
  }

  function patch(ctx) {
    const fillText = ctx.fillText;
    const drawImage = ctx.drawImage;
    const metrics = new Map(); // font + char -> { w, ink }
    let word = [];  // glyphs of the word being collected
    let prev = null; // end of the last glyph, in device pixels

    function measure(ch) {
      const key = ctx.font + '\u0000' + ch;
      let m = metrics.get(key);
      if (!m) {
        const tm = ctx.measureText(ch);
        const inkW = (tm.actualBoundingBoxLeft || 0) + (tm.actualBoundingBoxRight || 0);
        const inkH = (tm.actualBoundingBoxAscent || 0) + (tm.actualBoundingBoxDescent || 0);
        m = { w: tm.width, ink: inkW > 0 && inkH > 0 };
        metrics.set(key, m);
      }
      return m;
    }

    function flush() {
      const glyphs = word;
      word = [];
      const idx = emphasis(glyphs.map((g) => g.kind));
      if (!idx.length) return;
      ctx.save();
      for (const i of idx) {
        const g = glyphs[i];
        ctx.setTransform(g.m);
        ctx.font = g.font;
        ctx.strokeStyle = g.style;
        ctx.globalAlpha = g.alpha;
        ctx.globalCompositeOperation = g.op;
        ctx.lineWidth = g.size * STRENGTH;
        ctx.lineJoin = 'round';
        ctx.strokeText(g.ch, g.x, g.y);
      }
      ctx.restore();
    }

    ctx.fillText = function (text, x, y, maxWidth) {
      if (maxWidth === undefined) fillText.call(ctx, text, x, y);
      else fillText.call(ctx, text, x, y, maxWidth);
      if (typeof text !== 'string' || !text) return;
      const m = ctx.getTransform();
      const size = parseFloat(/(\d+(?:\.\d+)?)px/.exec(ctx.font)?.[1]) || 0;
      const scale = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c));
      const em = size * scale;
      if (!em) return;
      // A whole run in one call (fonts pdf.js could not load): treat it as one glyph.
      const ch = text;
      const { w, ink } = measure(ch);
      const kind = ink ? (ch.length === 1 ? kindOf(ch) : 'letter') : 'other';
      const dx = m.a * x + m.c * y + m.e;
      const dy = m.b * x + m.d * y + m.f;
      // Unit direction of the baseline in device space.
      const len = Math.hypot(m.a, m.b) || 1;
      const ux = m.a / len, uy = m.b / len;

      let newWord = !prev || kind === 'other' || prev.kind === 'other';
      if (!newWord) {
        const ox = dx - prev.x, oy = dy - prev.y;
        const along = ox * ux + oy * uy;   // gap after the previous glyph
        const across = -ox * uy + oy * ux; // jump to another line
        if (along > 0.18 * em || along < -0.35 * em || Math.abs(across) > 0.3 * em) newWord = true;
        if (Math.abs(em - prev.em) > 0.25 * em) newWord = true; // different size: a new run
      }
      if (newWord && word.length) flush();
      if (kind !== 'other') {
        word.push({ ch, x, y, m, font: ctx.font, style: ctx.fillStyle, alpha: ctx.globalAlpha, op: ctx.globalCompositeOperation, size, kind });
      }
      const adv = w * scale;
      prev = { x: dx + ux * adv, y: dy + uy * adv, em, kind };
    };

    // A scratch canvas is about to be copied onto this one: finish its last word first.
    ctx.drawImage = function (img, ...rest) {
      const child = byCanvas.get(img);
      if (child) child.flush();
      return drawImage.call(ctx, img, ...rest);
    };

    const state = {
      flush() { if (word.length) flush(); prev = null; },
      detach() {
        ctx.fillText = fillText;
        ctx.drawImage = drawImage;
        attached.delete(ctx);
        if (lastCtx === ctx) lastCtx = null;
      },
    };
    attached.set(ctx, state);
    return state;
  }

  window.BoldStarts = { attach, canvasFactory, prefixLen, emphasis, kindOf };
})();
