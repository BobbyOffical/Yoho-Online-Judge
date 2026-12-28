// Markdown/HTML renderer with offline KaTeX support. Raw HTML is escaped or allowlisted first.
import katex from './vendor/katex/katex.min.mjs';

export function renderMathText(raw) {
  let text = escapeHtml(decodeEntities(raw));
  const math = [];
  const put = (html) => { math.push(html); return `\u0001${math.length - 1}\u0001`; };
  const render = (tex, displayMode) => {
    try { return put(katex.renderToString(tex, { displayMode, throwOnError: false, strict: 'ignore' })); }
    catch { return escapeHtml(displayMode ? `$$${tex}$$` : `$${tex}$`); }
  };
  text = text.replace(/\$\$([\s\S]+?)\$\$/g, (_, tex) => render(tex.trim(), true));
  text = text.replace(/\$([^\s$](?:[^$\n]*?[^\s$])?)\$/g, (_, tex) => render(tex.trim(), false));
  text = text.replace(/\\\((.+?)\\\)/gs, (_, tex) => render(tex.trim(), false));
  text = text.replace(/\\\[(.+?)\\\]/gs, (_, tex) => render(tex.trim(), true));
  return text.replace(/\u0001(\d+)\u0001/g, (_, i) => math[Number(i)]);
}
export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function decodeEntities(value) {
  return String(value ?? '')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(Number.parseInt(n, 16)))
    .replace(/&nbsp;/gi, ' ').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"').replace(/&#39;|&apos;/gi, "'").replace(/&amp;/gi, '&');
}

const HTML_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'br', 'hr', 'strong', 'b', 'em', 'i', 'u', 's', 'del',
  'code', 'pre', 'blockquote', 'ul', 'ol', 'li', 'a', 'img', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
  'div', 'span', 'sup', 'sub',
]);
const VOID_TAGS = new Set(['br', 'hr', 'img']);

function safeUrl(raw, image = false) {
  const value = String(raw || '').trim();
  if (/^https?:\/\//i.test(value)) return value;
  if (image && /^data:image\/(?:png|jpeg|jpg|gif|webp);base64,[a-z0-9+/=\s]+$/i.test(value)) return value;
  return '';
}

function attrValue(attrs, name) {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? '') : '';
}

/** Render the HTML subset used by Hydro packages without allowing active content. */
export function sanitizeHtml(source) {
  let html = String(source ?? '').replace(/\r\n?/g, '\n');
  html = html.replace(/<!--[\s\S]*?-->/g, '');
  html = html.replace(/<(script|style|iframe|object|embed|svg|math)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '');
  const parts = html.split(/(<\/?[A-Za-z][^>]*>)/g);
  return parts.map((part) => {
    if (!part.startsWith('<')) return renderMathText(part);
    const m = /^<(\/?)([A-Za-z][A-Za-z0-9]*)([\s\S]*?)>$/.exec(part);
    if (!m) return escapeHtml(decodeEntities(part));
    const closing = !!m[1];
    const tag = m[2].toLowerCase();
    if (!HTML_TAGS.has(tag)) return '';
    if (closing) return VOID_TAGS.has(tag) ? '' : `</${tag}>`;
    let attrs = '';
    if (tag === 'a') {
      const href = safeUrl(attrValue(m[3], 'href'));
      if (!href) return '';
      attrs = ` href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer"`;
    } else if (tag === 'img') {
      const src = safeUrl(attrValue(m[3], 'src'), true);
      if (!src) return '';
      const alt = attrValue(m[3], 'alt');
      attrs = ` src="${escapeHtml(src)}" alt="${escapeHtml(alt)}" loading="lazy"`;
    } else if (tag === 'code') {
      const cls = attrValue(m[3], 'class');
      if (/^language-[A-Za-z0-9_+-]+$/.test(cls)) attrs = ` class="${cls}"`;
    }
    return `<${tag}${attrs}>`;
  }).join('');
}

function inline(raw) {
  let text = renderMathText(raw);
  const codeSpans = [];
  text = text.replace(/`([^`\n]+)`/g, (_, code) => {
    codeSpans.push(`<code>${escapeHtml(decodeEntities(code))}</code>`);
    return `\u0000${codeSpans.length - 1}\u0000`;
  });
  text = text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*\n]+)\*/g, '<em>$1</em>')
    .replace(/~~([^~]+)~~/g, '<del>$1</del>');
  return text.replace(/\u0000(\d+)\u0000/g, (_, i) => codeSpans[Number(i)]);
}

export function renderMarkdown(source) {
  const lines = String(source ?? '').replace(/\r\n?/g, '\n').split('\n');
  // Hydro packages usually ship problem statements as HTML blocks.
  if (/(?:<\/?(?:h[1-6]|p|pre|ul|ol|li|blockquote|table|div)\b)/i.test(source ?? '')) {
    return sanitizeHtml(source);
  }
  const out = [];
  let paragraph = [];
  let listType = null;
  let quote = [];
  let fence = null;
  let fenceLines = [];
  const closeParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${paragraph.map(inline).join('<br>')}</p>`);
      paragraph = [];
    }
  };
  const closeList = () => {
    if (listType) { out.push(`</${listType}>`); listType = null; }
  };
  const closeQuote = () => {
    if (quote.length) { out.push(`<blockquote>${quote.map(inline).join('<br>')}</blockquote>`); quote = []; }
  };
  const closeAll = () => { closeParagraph(); closeList(); closeQuote(); };
  for (const line of lines) {
    if (fence) {
      if (/^\s*```/.test(line)) {
        out.push(`<pre><code>${escapeHtml(decodeEntities(fenceLines.join('\n')))}</code></pre>`);
        fence = null; fenceLines = [];
      } else fenceLines.push(line);
      continue;
    }
    const fenceOpen = /^\s*```([A-Za-z0-9_+-]*)\s*$/.exec(line);
    if (fenceOpen) {
      closeAll();
      fence = fenceOpen[1] || 'text';
      continue;
    }
    if (!line.trim()) { closeAll(); continue; }
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) {
      closeAll();
      const level = Math.min(6, heading[1].length + 1);
      out.push(`<h${level}>${inline(heading[2])}</h${level}>`);
      continue;
    }
    if (/^\s*(?:---+|\*\*\*+|___+)\s*$/.test(line)) { closeAll(); out.push('<hr>'); continue; }
    if (/^\s*\$\$[\s\S]+\$\$\s*$/.test(line)) { closeAll(); out.push(`<div class="math-block">${renderMathText(line.trim())}</div>`); continue; }
    const quoteMatch = /^\s*>\s?(.*)$/.exec(line);
    if (quoteMatch) { closeParagraph(); closeList(); quote.push(quoteMatch[1]); continue; }
    closeQuote();
    const list = /^\s*([-*+]|\d+\.)\s+(.*)$/.exec(line);
    if (list) {
      closeParagraph();
      const type = /\d+\./.test(list[1]) ? 'ol' : 'ul';
      if (listType !== type) { closeList(); out.push(`<${type}>`); listType = type; }
      out.push(`<li>${inline(list[2])}</li>`);
      continue;
    }
    closeList();
    paragraph.push(line.trim());
  }
  if (fence) out.push(`<pre><code>${escapeHtml(decodeEntities(fenceLines.join('\n')))}</code></pre>`);
  closeAll();
  return out.join('\n');
}
