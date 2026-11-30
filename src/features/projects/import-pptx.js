'use strict';

const JSZip = require('jszip');

function decodeXml(s) {
  return String(s || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

function esc(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function attr(tag, name) {
  const m = String(tag || '').match(new RegExp('\\b' + name + '="([^"]*)"'));
  return m ? m[1] : null;
}

function emuPct(val, total) {
  const n = Number(val), t = Number(total);
  if (!t || !Number.isFinite(n)) return 0;
  return Math.round((n / t) * 1000) / 10;
}

function parseRels(xml) {
  const map = {};
  const src = String(xml || '');
  for (const m of src.matchAll(/<Relationship\b([^>]*)\/?>/g)) {
    const id = attr(m[1], 'Id');
    const target = attr(m[1], 'Target');
    const type = attr(m[1], 'Type') || '';
    if (id && target) map[id] = { target, type };
  }
  return map;
}

function resolveTarget(base, target) {
  if (!target) return null;
  if (/^https?:/i.test(target)) return target;
  const from = String(base || '').replace(/\/[^/]+$/, '/');
  const parts = (from + target).split('/');
  const out = [];
  for (const p of parts) {
    if (!p || p === '.') continue;
    if (p === '..') out.pop();
    else out.push(p);
  }
  return out.join('/');
}

function parseClrScheme(themeXml) {
  const scheme = {};
  const names = ['dk1', 'lt1', 'dk2', 'lt2', 'accent1', 'accent2', 'accent3', 'accent4', 'accent5', 'accent6', 'hlink', 'folHlink'];
  for (const name of names) {
    const block = String(themeXml || '').match(new RegExp('<(?:a:)?' + name + '\\b[\\s\\S]*?</(?:a:)?' + name + '>', 'i'));
    if (!block) continue;
    const srgb = block[0].match(/<(?:a:)?srgbClr\b[^>]*val="([^"]+)"/i);
    const last = block[0].match(/<(?:a:)?sysClr\b[^>]*lastClr="([^"]+)"/i);
    const val = (srgb && srgb[1]) || (last && last[1]);
    if (val) scheme[name] = '#' + val.replace(/^#/, '').toUpperCase();
  }
  return scheme;
}

function colourFrom(xml, scheme) {
  const src = String(xml || '');
  const srgb = src.match(/<(?:a:)?srgbClr\b[^>]*val="([0-9A-Fa-f]{6})"/);
  if (srgb) return '#' + srgb[1].toUpperCase();
  const schemeClr = src.match(/<(?:a:)?schemeClr\b[^>]*val="([^"]+)"/);
  if (schemeClr && scheme) {
    const key = schemeClr[1];
    if (scheme[key]) return scheme[key];
  }
  const prst = src.match(/<(?:a:)?prstClr\b[^>]*val="([^"]+)"/);
  if (prst && prst[1] === 'white') return '#FFFFFF';
  if (prst && prst[1] === 'black') return '#000000';
  return null;
}

function firstXfrm(xml) {
  const block = String(xml || '').match(/<(?:a:|p:)?xfrm\b[\s\S]*?<\/(?:a:|p:)?xfrm>/);
  if (!block) return null;
  const off = block[0].match(/<(?:a:)?off\b([^>]*)\/?>/);
  const ext = block[0].match(/<(?:a:)?ext\b([^>]*)\/?>/);
  if (!off || !ext) return null;
  return { x: Number(attr(off[1], 'x') || 0), y: Number(attr(off[1], 'y') || 0), cx: Number(attr(ext[1], 'cx') || 0), cy: Number(attr(ext[1], 'cy') || 0) };
}

function slideBackground(xml, scheme) {
  const bg = String(xml || '').match(/<(?:p:)?bg\b[\s\S]*?<\/(?:p:)?bg>/) || String(xml || '').match(/<(?:p:)?bgPr\b[\s\S]*?<\/(?:p:)?bgPr>/);
  if (!bg) return null;
  return colourFrom(bg[0], scheme);
}

function parseRuns(boxXml, scheme) {
  const paragraphs = [];
  for (const p of String(boxXml || '').matchAll(/<(?:a:)?p\b[^>]*>[\s\S]*?<\/(?:a:)?p>/g)) {
    const parts = [];
    for (const r of p[0].matchAll(/<(?:a:)?r\b[^>]*>[\s\S]*?<\/(?:a:)?r>/g)) {
      const t = r[0].match(/<(?:a:)?t\b[^>]*>([\s\S]*?)<\/(?:a:)?t>/);
      if (!t) continue;
      const text = decodeXml(t[1]);
      if (!text) continue;
      const rPr = r[0].match(/<(?:a:)?rPr\b([^>]*)>([\s\S]*?)<\/(?:a:)?rPr>/) || r[0].match(/<(?:a:)?rPr\b([^>]*)\/>/);
      const attrs = rPr ? rPr[1] : '';
      const inner = rPr && rPr[2] ? rPr[2] : '';
      const sz = attr(attrs, 'sz');
      const bold = attr(attrs, 'b');
      const italic = attr(attrs, 'i');
      const color = colourFrom((rPr && rPr[0]) || inner, scheme);
      parts.push({
        text,
        fontSize: sz ? (Number(sz) / 100) + 'pt' : null,
        bold: bold === '1' || bold === 'true',
        italic: italic === '1' || italic === 'true',
        color,
      });
    }
    if (parts.length) paragraphs.push(parts);
  }
  return paragraphs;
}

function runsToHtml(paragraphs) {
  return paragraphs.map((runs) => {
    return runs.map((r) => {
      let t = esc(r.text);
      if (r.bold) t = `<strong>${t}</strong>`;
      if (r.italic) t = `<em>${t}</em>`;
      const styles = [];
      if (r.color) styles.push('color:' + r.color);
      if (r.fontSize) styles.push('font-size:' + r.fontSize);
      if (styles.length) t = `<span style="${styles.join(';')}">${t}</span>`;
      return t;
    }).join('');
  }).join('<br>');
}

function firstStyle(paragraphs) {
  for (const runs of paragraphs) {
    for (const r of runs) {
      if (r.text && r.text.trim()) return r;
    }
  }
  return null;
}

function allText(xml) {
  return [...String(xml || '').matchAll(/<(?:a:)?t\b[^>]*>([\s\S]*?)<\/(?:a:)?t>/g)]
    .map((m) => decodeXml(m[1]).trim())
    .filter(Boolean);
}

async function loadPart(zip, name) {
  const file = zip.file(name) || zip.file(name.replace(/^\//, ''));
  if (!file) return '';
  return file.async('string');
}

async function fromPptx(buffer, { uploadImage } = {}) {
  const zip = await JSZip.loadAsync(buffer);
  const pres = await loadPart(zip, 'ppt/presentation.xml');
  const sz = pres.match(/<(?:p:)?sldSz\b([^>]*)\/?>/);
  const slideCx = Number((sz && attr(sz[1], 'cx')) || 9144000);
  const slideCy = Number((sz && attr(sz[1], 'cy')) || 5143500);

  let scheme = {};
  const themeName = Object.keys(zip.files).find((n) => /ppt\/theme\/theme\d+\.xml$/i.test(n));
  if (themeName) scheme = parseClrScheme(await loadPart(zip, themeName));

  const presRels = parseRels(await loadPart(zip, 'ppt/_rels/presentation.xml.rels'));
  const slideNames = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/i.test(n))
    .sort((a, b) => Number(a.match(/(\d+)/)[1]) - Number(b.match(/(\d+)/)[1]));

  const slides = [];
  for (const name of slideNames) {
    const xml = await loadPart(zip, name);
    const relsName = name.replace(/slides\/(slide\d+\.xml)$/i, 'slides/_rels/$1.rels');
    const rels = parseRels(await loadPart(zip, relsName));
    let bg = slideBackground(xml, scheme);
    if (!bg) {
      const layoutRel = Object.values(rels).find((r) => /slideLayout/i.test(r.type || r.target || ''));
      if (layoutRel) {
        const layoutPath = resolveTarget(name, layoutRel.target);
        if (layoutPath) bg = slideBackground(await loadPart(zip, layoutPath), scheme);
      }
    }

    const boxes = [];
    // Pictures
    for (const pic of xml.matchAll(/<(?:p:)?pic\b[\s\S]*?<\/(?:p:)?pic>/g)) {
      const xfrm = firstXfrm(pic[0]) || { x: 0, y: 0, cx: slideCx / 3, cy: slideCy / 3 };
      const embed = pic[0].match(/<(?:a:)?blip\b[^>]*(?:r:embed|embed)="([^"]+)"/) || pic[0].match(/(?:r:embed|embed)="([^"]+)"/);
      const rid = embed && embed[1];
      const rel = rid && rels[rid];
      let src = null;
      if (rel && /image/i.test(rel.type || '') || (rel && !/hyperlink/i.test(rel.type || ''))) {
        const mediaPath = rel && resolveTarget(name, rel.target);
        if (mediaPath && zip.file(mediaPath)) {
          const buf = Buffer.from(await zip.file(mediaPath).async('uint8array'));
          const base = mediaPath.split('/').pop() || 'image.png';
          const ext = (base.match(/\.([a-z0-9]+)$/i) || [])[1] || 'png';
          const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'gif' ? 'image/gif' : ext === 'webp' ? 'image/webp' : 'image/png';
          if (typeof uploadImage === 'function') {
            try { src = await uploadImage(buf, base, mime); } catch (_) { src = null; }
          }
          if (!src) src = `data:${mime};base64,${buf.toString('base64')}`;
        }
      }
      if (src) {
        boxes.push({
          type: 'image',
          x: emuPct(xfrm.x, slideCx),
          y: emuPct(xfrm.y, slideCy),
          w: emuPct(xfrm.cx, slideCx),
          h: emuPct(xfrm.cy, slideCy),
          src,
        });
      }
    }

    // Text shapes (and leftover graphic-frame text as a fallback)
    const shapeRe = /<(?:p:)?sp\b[\s\S]*?<\/(?:p:)?sp>/g;
    for (const sp of xml.matchAll(shapeRe)) {
      const xfrm = firstXfrm(sp[0]) || { x: 0, y: 0, cx: slideCx, cy: slideCy / 6 };
      const paragraphs = parseRuns(sp[0], scheme);
      if (!paragraphs.length) continue;
      const st = firstStyle(paragraphs);
      boxes.push({
        type: 'text',
        x: emuPct(xfrm.x, slideCx),
        y: emuPct(xfrm.y, slideCy),
        w: emuPct(xfrm.cx, slideCx),
        h: emuPct(xfrm.cy, slideCy),
        fontSize: st && st.fontSize,
        color: st && st.color,
        bold: !!(st && st.bold),
        html: runsToHtml(paragraphs),
        text: paragraphs.map((runs) => runs.map((r) => r.text).join('')).join('\n'),
      });
    }

    // Charts / SmartArt: pull visible text if any
    for (const gf of xml.matchAll(/<(?:p:)?graphicFrame\b[\s\S]*?<\/(?:p:)?graphicFrame>/g)) {
      const texts = allText(gf[0]);
      if (!texts.length) continue;
      const xfrm = firstXfrm(gf[0]) || { x: 0, y: 0, cx: slideCx / 2, cy: slideCy / 3 };
      boxes.push({
        type: 'text',
        x: emuPct(xfrm.x, slideCx),
        y: emuPct(xfrm.y, slideCy),
        w: emuPct(xfrm.cx, slideCx),
        h: emuPct(xfrm.cy, slideCy),
        html: texts.map((t) => esc(t)).join('<br>'),
        text: texts.join('\n'),
      });
    }

    slides.push({
      bg: bg || null,
      layout: boxes.length ? 'free' : 'title-body',
      boxes,
      title: (boxes.find((b) => b.type === 'text' && b.text) || {}).text || '',
    });
  }

  return { slides, slideCx, slideCy };
}

function boxesHtml(slide) {
  const bg = slide.bg ? `background:${esc(slide.bg)};` : '';
  const boxes = (slide.boxes || []).map((b) => {
    const box = `position:absolute;left:${Number(b.x) || 0}%;top:${Number(b.y) || 0}%;width:${Number(b.w) || 0}%;` +
      (b.h != null ? `height:${Number(b.h) || 0}%;` : '');
    if (b.type === 'image' && b.src) {
      return `<img data-type="slide-box" src="${esc(b.src)}" alt="" style="${box}object-fit:contain;">`;
    }
    const st = [box, 'overflow:hidden', 'margin:0', 'box-sizing:border-box'];
    if (b.fontSize) st.push('font-size:' + b.fontSize);
    if (b.color) st.push('color:' + b.color);
    if (b.bold) st.push('font-weight:700');
    return `<p data-type="slide-box" style="${st.join(';')}">${b.html || esc(b.text || '')}</p>`;
  }).join('');
  const dataBg = slide.bg ? ` data-bg="${esc(slide.bg)}"` : '';
  return `<section data-type="slide" data-layout="free" class="proj-slide"${dataBg} style="${bg}position:relative;overflow:hidden;padding:0;">${boxes || '<p></p>'}</section>`;
}

module.exports = { fromPptx, boxesHtml, emuPct, parseRels, colourFrom };
