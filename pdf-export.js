/* Offline, direct-download PDF renderer for MarkDesk. */
window.createMarkDeskPdf = async function createMarkDeskPdf(doc) {
  await document.fonts.ready;
  const pageW = 1240, pageH = 1754, margin = 112, contentW = pageW - margin * 2;
  const pages = [];
  let canvas, ctx, y, inCode = false;

  function newPage(first = false) {
    if (pages.length >= 30) throw new Error('PDF export is limited to 30 pages to protect browser memory. Export as Markdown or HTML for larger documents.');
    canvas = document.createElement('canvas');
    canvas.width = pageW; canvas.height = pageH;
    ctx = canvas.getContext('2d', { alpha: false });
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, pageW, pageH); ctx.textBaseline = 'top';
    if (first) {
      y = margin;
      write(doc.title || 'Untitled document', 0, '700 46px "DM Sans",Arial,sans-serif', '#17171d', 60);
      y += 20;
    } else {
      ctx.font = '500 18px "DM Sans",Arial,sans-serif'; ctx.fillStyle = '#777783';
      ctx.fillText(doc.title || 'Untitled document', margin, 48);
      ctx.fillStyle = '#e4e4ea'; ctx.fillRect(margin, 82, contentW, 2); y = 112;
    }
    pages.push(canvas);
  }

  function wrap(text, font, width) {
    ctx.font = font;
    const result = [];
    for (const paragraph of String(text).split('\n')) {
      if (!paragraph) { result.push(''); continue; }
      let line = '';
      for (const word of paragraph.split(/\s+/)) {
        const next = line ? `${line} ${word}` : word;
        if (ctx.measureText(next).width <= width) { line = next; continue; }
        if (line) result.push(line);
        line = '';
        if (ctx.measureText(word).width <= width) { line = word; continue; }
        let part = '';
        for (const char of Array.from(word)) {
          if (part && ctx.measureText(part + char).width > width) { result.push(part); part = char; }
          else part += char;
        }
        line = part;
      }
      if (line) result.push(line);
    }
    return result;
  }

  function ensure(height) { if (y + height > pageH - margin) newPage(false); }
  function write(text, indent = 0, font = '29px "DM Sans",Arial,sans-serif', color = '#30303a', lineHeight = 44) {
    const rows = wrap(text, font, contentW - indent);
    for (const row of rows) {
      ensure(lineHeight); ctx.font = font; ctx.fillStyle = color;
      if (row) ctx.fillText(row, margin + indent, y);
      y += lineHeight;
    }
  }
  function inline(text) {
    return String(text).replace(/!\[([^\]]*)\]\([^)]+\)/g, '[Image: $1]')
      .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)').replace(/<https?:\/\/[^>]+>/g, m => m.slice(1, -1))
      .replace(/<[^>]*>/g, '').replace(/`([^`]+)`/g, '$1').replace(/\*\*(.*?)\*\*/g, '$1')
      .replace(/__(.*?)__/g, '$1').replace(/\*(.*?)\*/g, '$1').replace(/_(.*?)_/g, '$1').replace(/~~(.*?)~~/g, '$1');
  }

  newPage(true);
  const lines = String(doc.content || '').replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^\s*```/.test(line)) { inCode = !inCode; y += 8; continue; }
    if (inCode) {
      const font = '24px "DM Mono",Consolas,monospace';
      for (const row of wrap(line || ' ', font, contentW - 48)) {
        ensure(40); ctx.fillStyle = '#f3f3f7'; ctx.fillRect(margin, y, contentW, 38);
        ctx.font = font; ctx.fillStyle = '#34343f'; ctx.fillText(row, margin + 24, y + 5); y += 40;
      }
      continue;
    }
    if (!line.trim()) { y += 16; continue; }
    const heading = line.match(/^(#{1,6})\s+(.+)$/);
    if (heading) {
      const size = [0, 44, 38, 34, 31, 29, 27][heading[1].length]; y += 12;
      write(inline(heading[2]), 0, `700 ${size}px "DM Sans",Arial,sans-serif`, '#17171d', size * 1.35); y += 8; continue;
    }
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) { ensure(28); ctx.fillStyle = '#dedee6'; ctx.fillRect(margin, y + 10, contentW, 2); y += 28; continue; }
    if (/^\s*>/.test(line)) {
      const before = y; write(inline(line.replace(/^\s*>\s?/, '')), 28, 'italic 29px "DM Sans",Arial,sans-serif', '#60606c', 43);
      ctx.fillStyle = '#8b5cf6'; ctx.fillRect(margin, before + 2, 4, Math.max(35, y - before - 8)); y += 6; continue;
    }
    const list = line.match(/^(\s*)([-+*]|\d+[.)])\s+(.+)$/);
    if (list) {
      const indent = Math.min(80, list[1].length * 16), marker = /^\d/.test(list[2]) ? list[2] : '•';
      ensure(44); ctx.font = '600 28px "DM Sans",Arial,sans-serif'; ctx.fillStyle = '#6d28d9'; ctx.fillText(marker, margin + indent, y);
      write(inline(list[3]), indent + 32); y += 3; continue;
    }
    if (line.includes('|') && i + 1 < lines.length && /^\s*\|?\s*:?-{3,}/.test(lines[i + 1])) {
      const row = inline(line.replace(/^\s*\|?|\|?\s*$/g, '').replace(/\|/g, '   •   '));
      write(row, 0, '600 27px "DM Sans",Arial,sans-serif', '#252530', 40); ctx.fillStyle = '#e4e4ea'; ctx.fillRect(margin, y, contentW, 2); y += 6; i++; continue;
    }
    if (line.includes('|')) { write(inline(line.replace(/^\s*\|?|\|?\s*$/g, '').replace(/\|/g, '   •   ')), 8, '26px "DM Sans",Arial,sans-serif', '#3c3c47', 39); continue; }
    let paragraph = line.trim();
    while (i + 1 < lines.length && lines[i + 1].trim() && !/^(?:#{1,6}\s|\s*>|\s*[-+*]\s|\s*\d+[.)]\s|\s*```)/.test(lines[i + 1]) && !lines[i + 1].includes('|')) paragraph += ` ${lines[++i].trim()}`;
    write(inline(paragraph)); y += 8;
  }

  pages.forEach((page, i) => {
    const c = page.getContext('2d'); c.fillStyle = '#e5e5eb'; c.fillRect(margin, pageH - 82, contentW, 2);
    c.font = '22px "DM Sans",Arial,sans-serif'; c.fillStyle = '#777783'; c.fillText('MarkDesk', margin, pageH - 62);
    const label = `${i + 1} / ${pages.length}`; c.fillText(label, pageW - margin - c.measureText(label).width, pageH - 62);
  });

  const images = [];
  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const jpeg = await new Promise((resolve, reject) => page.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not render a PDF page')), 'image/jpeg', .9));
    images.push(new Uint8Array(await jpeg.arrayBuffer()));
    pages[i] = null; // Release the high-resolution canvas as soon as its compressed page is captured.
  }
  canvas = null;
  ctx = null;
  const ascii = text => Uint8Array.from(text, c => c.charCodeAt(0) & 255), header = ascii('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'), chunks = [header], offsets = [0]; let size = header.length;
  const addObject = (id, body) => { offsets[id] = size; const object = [ascii(`${id} 0 obj\n`), ...body, ascii('\nendobj\n')]; chunks.push(...object); size += object.reduce((n, part) => n + part.length, 0); };
  const pageRefs = images.map((_, i) => 3 + i * 3), objectCount = 2 + images.length * 3;
  addObject(1, [ascii('<< /Type /Catalog /Pages 2 0 R >>')]);
  addObject(2, [ascii(`<< /Type /Pages /Kids [${pageRefs.map(id => `${id} 0 R`).join(' ')}] /Count ${images.length} >>`)]);
  images.forEach((image, i) => {
    const page = 3 + i * 3, content = page + 1, imageId = page + 2;
    addObject(page, [ascii(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595.28 841.89] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${content} 0 R >>`)]);
    const stream = 'q\n595.28 0 0 841.89 0 0 cm\n/Im0 Do\nQ';
    addObject(content, [ascii(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`)]);
    addObject(imageId, [ascii(`<< /Type /XObject /Subtype /Image /Width 1240 /Height 1754 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${image.length} >>\nstream\n`), image, ascii('\nendstream')]);
  });
  const xref = size, xrefLines = ['xref\n', `0 ${objectCount + 1}\n`, '0000000000 65535 f \n'];
  for (let i = 1; i <= objectCount; i++) xrefLines.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  chunks.push(ascii(xrefLines.join('')), ascii(`trailer\n<< /Size ${objectCount + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`));
  return new Blob(chunks, { type: 'application/pdf' });
};
