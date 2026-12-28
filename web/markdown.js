// Small, dependency-free Markdown renderer. Raw HTML is always escaped first.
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

function inline(raw) {
  let text = escapeHtml(decodeEntities(raw));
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
