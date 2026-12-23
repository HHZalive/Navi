/* Small dependency-free Markdown renderer for assistant answers. */
(function () {
  'use strict';

  function escapeHtml(value) {
    return String(value == null ? '' : value)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function inlineFormat(escapedText) {
    const codeTokens = [];
    let s = escapedText.replace(/`([^`\n]+)`/g, function (_m, code) {
      const idx = codeTokens.push(code) - 1;
      return '\u0000C' + idx + '\u0000';
    });

    // Markdown links (http/https only). Text is already HTML-escaped.
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, function (_m, label, url) {
      return '<a href="' + url + '" data-external="true">' + label + '</a>';
    });
    // Bare URLs
    s = s.replace(/(^|[\s(])((?:https?:\/\/)[^\s<)]+)/g, function (_m, lead, url) {
      return lead + '<a href="' + url + '" data-external="true">' + url + '</a>';
    });
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    s = s.replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[\s(（])\*([^*\n]+)\*(?=[\s).,!?:;，。！？；：）]|$)/g, '$1<em>$2</em>');
    s = s.replace(/\u0000C(\d+)\u0000/g, function (_m, idx) {
      return '<code>' + codeTokens[Number(idx)] + '</code>';
    });
    return s;
  }

  function codeBlockHtml(lang, code) {
    const label = escapeHtml(lang || 'text');
    return '<div class="code-block"><div class="code-head"><span>' + label + '</span>'
      + '<button type="button" data-copy-code="true">复制</button></div>'
      + '<pre><code>' + escapeHtml(code) + '</code></pre></div>';
  }

  function renderMarkdown(text) {
    const src = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
    if (!src.trim()) return '';
    const blocks = [];

    // Closed fenced code blocks first.
    let s = src.replace(/```([^\n`]*)\n?([\s\S]*?)```/g, function (_m, lang, code) {
      const idx = blocks.push({ lang: String(lang || '').trim().split(/\s+/)[0] || 'text', code: code.replace(/\n$/, '') }) - 1;
      return '\n\u0000B' + idx + '\u0000\n';
    });
    // A trailing, still-open fence (common while streaming).
    s = s.replace(/```([^\n`]*)\n?([\s\S]*)$/, function (_m, lang, code) {
      const idx = blocks.push({ lang: String(lang || '').trim().split(/\s+/)[0] || 'text', code: code.replace(/\n$/, '') }) - 1;
      return '\n\u0000B' + idx + '\u0000\n';
    });

    const lines = s.split('\n');
    const html = [];
    let paragraph = [];
    let listType = '';
    let listItems = [];

    function flushParagraph() {
      if (!paragraph.length) return;
      const joined = inlineFormat(escapeHtml(paragraph.join('\n'))).replace(/\n/g, '<br>');
      html.push('<p>' + joined + '</p>');
      paragraph = [];
    }

    function flushList() {
      if (!listType) return;
      html.push('<' + listType + '>' + listItems.map(function (item) {
        return '<li>' + inlineFormat(escapeHtml(item)) + '</li>';
      }).join('') + '</' + listType + '>');
      listType = '';
      listItems = [];
    }

    function flushAll() {
      flushParagraph();
      flushList();
    }

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const trimmed = line.trim();

      const blockMatch = trimmed.match(/^\u0000B(\d+)\u0000$/);
      if (blockMatch) {
        flushAll();
        const block = blocks[Number(blockMatch[1])];
        if (block) html.push(codeBlockHtml(block.lang, block.code));
        continue;
      }

      if (!trimmed) {
        flushAll();
        continue;
      }

      const heading = trimmed.match(/^(#{1,4})\s+(.+?)\s*#*$/);
      if (heading) {
        flushAll();
        const level = Math.min(4, heading[1].length);
        const tag = level <= 2 ? 'h3' : 'h4';
        html.push('<' + tag + '>' + inlineFormat(escapeHtml(heading[2])) + '</' + tag + '>');
        continue;
      }

      if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
        flushAll();
        html.push('<hr>');
        continue;
      }

      const ul = trimmed.match(/^[-*+]\s+(.+)$/);
      if (ul) {
        flushParagraph();
        if (listType && listType !== 'ul') flushList();
        listType = 'ul';
        listItems.push(ul[1]);
        continue;
      }

      const ol = trimmed.match(/^\d+[.)]\s+(.+)$/);
      if (ol) {
        flushParagraph();
        if (listType && listType !== 'ol') flushList();
        listType = 'ol';
        listItems.push(ol[1]);
        continue;
      }

      if (listType) {
        // Lazy continuation line belongs to the previous list item unless blank.
        if (/^\s{2,}\S/.test(line) && listItems.length) {
          listItems[listItems.length - 1] += ' ' + trimmed;
          continue;
        }
        flushList();
      }

      if (/^>\s?/.test(trimmed)) {
        paragraph.push(trimmed.replace(/^>\s?/, ''));
        continue;
      }

      paragraph.push(line);
    }

    flushAll();
    return html.join('');
  }

  window.renderMarkdown = renderMarkdown;
  window.escapeHtml = escapeHtml;
})();