#!/usr/bin/env node
// Zero-dep single-source-of-truth browser DOM audit probe for `recast`.
// Pure JS (no child_process, no env reads). In the page it re-requests only image URLs the page's own CSS already uses.
// The printed expression returns a promise: await it (page.evaluate does; raw CDP needs awaitPromise: true).
//
// Usage:
//   node dom-audit.mjs --print      # prints ready-to-eval browser IIFE for Playwright / CDP
//   node dom-audit.mjs --self-test  # verifies all deterministic checks against synthetic failing DOMs

export async function runDomAuditInBrowser() {
  const issues = [];
  const vw = window.innerWidth;
  const vh = window.innerHeight || 900;

  let colorCtx = null;
  function parseRgba(str) {
    if (!str || str === 'transparent') return null;
    const m = str.match(/rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)(?:[\s,/]+([\d.]+))?\s*\)/i);
    if (m) return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
    // Resolve CSS Color 4 formats (oklch, oklab, color-mix, hsl, etc.) via a 1x1 canvas when in a browser.
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
      try {
        if (!colorCtx) {
          const c = document.createElement('canvas');
          c.width = 1;
          c.height = 1;
          colorCtx = c.getContext('2d', { willReadFrequently: true });
        }
        if (colorCtx) {
          colorCtx.clearRect(0, 0, 1, 1);
          colorCtx.fillStyle = 'rgba(0, 0, 0, 0)';
          colorCtx.fillStyle = str;
          if (colorCtx.fillStyle === 'rgba(0, 0, 0, 0)') return null;
          colorCtx.fillRect(0, 0, 1, 1);
          const d = colorCtx.getImageData(0, 0, 1, 1).data;
          return { r: d[0], g: d[1], b: d[2], a: d[3] / 255 };
        }
      } catch {
        return null;
      }
    }
    return null;
  }

  function compositeOver(fg, bg, extraOpacity = 1) {
    const a = Math.max(0, Math.min(1, (fg.a ?? 1) * extraOpacity));
    return {
      r: fg.r * a + bg.r * (1 - a),
      g: fg.g * a + bg.g * (1 - a),
      b: fg.b * a + bg.b * (1 - a),
      a: 1,
    };
  }

  function relLuminance({ r, g, b }) {
    const ch = [r, g, b].map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
  }

  function contrastRatio(c1, c2) {
    const l1 = relLuminance(c1);
    const l2 = relLuminance(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }

  function effectiveOpacity(el) {
    let op = 1;
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const v = parseFloat(getComputedStyle(cur).opacity);
      if (!Number.isNaN(v)) op *= v;
      cur = cur.parentElement;
    }
    return op;
  }

  // A ground can be a positioned sibling instead of an ancestor. Returns the topmost one lying fully under el.
  const siblingLayers = new WeakMap();
  function getPositionedSiblings(parent) {
    let list = siblingLayers.get(parent);
    if (list) return list;
    list = [];
    const children = parent.children || [];
    for (let idx = 0; idx < children.length; idx++) {
      const layer = children[idx];
      const cs = getComputedStyle(layer);
      if (!/^(?:absolute|fixed)$/.test(cs.position) || cs.visibility === 'hidden' || cs.display === 'none') continue;
      const fill = parseRgba(cs.backgroundColor);
      const image = (cs.backgroundImage && cs.backgroundImage !== 'none') || /^(?:canvas|video|img)$/i.test(layer.tagName);
      if ((!image && !(fill && fill.a >= 0.99)) || effectiveOpacity(layer) < 0.99) continue;
      list.push({
        layer,
        idx,
        position: cs.position,
        z: parseInt(cs.zIndex, 10) || 0,
        fill,
        image: Boolean(image),
        rect: layer.getBoundingClientRect(),
      });
    }
    siblingLayers.set(parent, list);
    return list;
  }

  function siblingGround(el, branch) {
    const parent = branch.parentElement;
    if (!parent) return null;
    const layers = getPositionedSiblings(parent);
    if (!layers.length) return null;
    const inside = el.getBoundingClientRect();
    const own = getComputedStyle(branch);
    const raised = own.position && own.position !== 'static';
    const ownZ = parseInt(own.zIndex, 10) || 0;
    const branchIdx = Array.prototype.indexOf.call(parent.children || [], branch);
    let best = null;
    for (const item of layers) {
      if (item.layer === branch) continue;
      const before = item.idx < branchIdx;
      const under = raised ? item.z < ownZ || (item.z === ownZ && before) : item.z < 0;
      if (!under) continue;
      const r = item.rect;
      const follows = item.position === 'fixed' && r.height >= vh * 0.9; // behind the words wherever they scroll
      if (r.left > inside.left + 1 || r.right < inside.right - 1 || (!follows && (r.top > inside.top + 1 || r.bottom < inside.bottom - 1))) continue;
      if (!best || item.z >= best.z) best = { z: item.z, color: item.image ? null : item.fill, hasBgImage: item.image };
    }
    return best;
  }

  /** A fill painted by an element's own ::before/::after behind its words, as slanted or notched buttons do. */
  function pseudoGround(el, host) {
    if (!document.createRange) return null;
    let context = host;
    for (; context && context.nodeType === 1; context = context.parentElement) {
      const cs = getComputedStyle(context);
      if (cs.isolation === 'isolate' || (cs.transform && cs.transform !== 'none') || parseFloat(cs.opacity) < 1
        || (cs.position !== 'static' && cs.zIndex !== 'auto') || /^(?:fixed|sticky)$/.test(cs.position)) break;
      const own = parseRgba(cs.backgroundColor);
      if ((own && own.a > 0) || (cs.backgroundImage && cs.backgroundImage !== 'none')) return null; // painted over the fill
    }
    let best = null;
    for (const pseudo of ['::before', '::after']) {
      const cs = getComputedStyle(host, pseudo);
      if (!cs.content || cs.content === 'none' || cs.position !== 'absolute' || !(parseInt(cs.zIndex, 10) < 0)) continue;
      if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.99) continue;
      const m = /^matrix\(([^)]+)\)$/.exec(cs.transform);
      const [sx, ky, , sy, tx, ty] = m ? m[1].split(',').map(Number) : [1, 0, 0, 1, 0, 0];
      if ((cs.transform !== 'none' && !m) || Math.abs(sx - 1) > 0.02 || Math.abs(sy - 1) > 0.02 || ky || tx || ty) continue; // only a skew keeps the box over the words
      const image = cs.backgroundImage && cs.backgroundImage !== 'none';
      const fill = parseRgba(cs.backgroundColor);
      if (!image && !(fill && fill.a >= 0.99)) continue;
      const range = document.createRange();
      range.selectNodeContents(el);
      const words = range.getBoundingClientRect();
      const box = host.getBoundingClientRect();
      const left = box.left + host.clientLeft + parseFloat(cs.left);
      const top = box.top + host.clientTop + parseFloat(cs.top);
      if (!(left <= words.left + 2 && top <= words.top + 2 && left + parseFloat(cs.width) >= words.right - 2 && top + parseFloat(cs.height) >= words.bottom - 2)) continue;
      const z = parseInt(cs.zIndex, 10);
      if (!best || z >= best.z) best = { z, color: image ? null : fill, hasBgImage: Boolean(image) };
    }
    return best;
  }

  function effectiveBgInfo(el, solidOnly = false, fallbackRoot = null) {
    const translucent = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const cs = getComputedStyle(cur);
      const painted = solidOnly ? null : pseudoGround(el, cur);
      if (painted) {
        const color = painted.color && translucent.reduceRight((out, layer) => compositeOver(layer, out), painted.color);
        return { color, hasBgImage: painted.hasBgImage };
      }
      const parsed = parseRgba(cs.backgroundColor);
      const image = cs.backgroundImage && cs.backgroundImage !== 'none';
      if (parsed && parsed.a >= 0.99 && !(solidOnly && image)) {
        let out = parsed;
        for (let i = translucent.length - 1; i >= 0; i--) {
          out = compositeOver(translucent[i], out);
        }
        return { color: out, hasBgImage: false };
      }
      if (image) {
        return { color: null, hasBgImage: true };
      }
      if (parsed && parsed.a > 0) translucent.push(parsed);
      const ground = solidOnly ? null : siblingGround(el, cur);
      if (ground) {
        const color = ground.color && translucent.reduceRight((out, layer) => compositeOver(layer, out), ground.color);
        return { color, hasBgImage: ground.hasBgImage };
      }
      cur = cur.parentElement;
    }
    if (!solidOnly && fallbackRoot) {
      const color = translucent.reduceRight((out, layer) => compositeOver(layer, out), fallbackRoot);
      return { color, hasBgImage: false };
    }
    if (!solidOnly && translucent.length) {
      const top = translucent.find((c) => c.a >= 0.75);
      if (top) return { color: top, hasBgImage: false };
    }
    return { color: null, hasBgImage: false };
  }

  function effectiveBg(el) {
    return effectiveBgInfo(el).color;
  }

  function hasDirectText(el) {
    if (el.childNodes && typeof el.childNodes.length === 'number') {
      for (const n of el.childNodes) {
        if (n.nodeType === 3 && /\S/.test(n.nodeValue || '')) return true;
      }
      return false;
    }
    return Boolean((el.innerText || '').trim());
  }

  // 1. Horizontal overflow
  const sw = document.documentElement.scrollWidth;
  if (sw > vw + 1) issues.push({ id: 'overflow', detail: 'scrollWidth ' + sw + ' > innerWidth ' + vw });

  // A page-size trigger can sit outside nav, with a portalled listbox.
  const reviews = [];
  const pager = '[aria-label*="pagination" i], [data-pagination]';
  const sizes = [...document.querySelectorAll('select, [role="combobox"], button[aria-haspopup], [data-page-size]')].filter(el => {
    if (!el.getBoundingClientRect().width || getComputedStyle(el).visibility === 'hidden') return false;
    const label = [el.getAttribute('aria-label'), el.getAttribute('name'), el.id, el.closest('label')?.innerText,
      ...(el.getAttribute('aria-labelledby') || '').split(/\s+/).map(id => document.getElementById(id)?.innerText)].join(' ');
    return el.hasAttribute('data-page-size') ||
      /(?:rows|items|records)\s*per\s*page|page[-_ ]?size|baris per halaman/i.test(label) ||
      (el.closest(pager) && /^\d+$/.test((el instanceof HTMLSelectElement ? el.value : el.textContent).trim()));
  });
  for (const el of sizes) {
    const native = el instanceof HTMLSelectElement;
    const cs = getComputedStyle(el);
    const box = el.getBoundingClientRect();
    let gap;
    if (native) {
      const ctx = document.createElement('canvas').getContext('2d');
      ctx.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
      let widest = 0;
      for (const opt of el.options) widest = Math.max(widest, ctx.measureText(opt.label).width);
      // The UA arrow has no DOM rect. Estimate its slot only for default appearance.
      if (cs.appearance === 'auto') gap = el.clientWidth - parseFloat(cs.paddingInlineStart)
        - parseFloat(cs.paddingInlineEnd) - widest - 16;
      reviews.push('Open native page size on target OS and verify theme, contrast, selection, keyboard and focus.');
    } else {
      const icon = el.querySelector('svg, [data-chevron]');
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      while (icon && walker.nextNode()) {
        const node = walker.currentNode;
        if (!/\d/.test(node.textContent) || icon.contains(node)) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        const value = range.getBoundingClientRect();
        if (!value.width) continue;
        const arrow = icon.getBoundingClientRect();
        gap = Math.max(arrow.left - value.right, value.left - arrow.right);
        break;
      }
      if (el.getAttribute('aria-expanded') === 'true') {
        const popup = document.getElementById(el.getAttribute('aria-controls'));
        if (!popup?.getClientRects().length) {
          reviews.push('Locate the visible page size popup and verify its trigger association.');
        } else {
          const bg = effectiveBg(el);
          const menu = effectiveBg(popup);
          if (bg && menu && Math.abs(relLuminance(bg) - relLuminance(menu)) > 0.6) {
            issues.push({ id: 'page-size-popup-theme', detail: 'Use the shared Select surface tokens in the popup portal.' });
          }
          const options = popup.querySelectorAll('[role="option"]:not([aria-disabled="true"])');
          let visibleOptions = 0;
          let needsContrastReview = false;
          for (const option of options) {
            const optStyle = getComputedStyle(option);
            if (!option.getClientRects().length || optStyle.visibility === 'hidden') continue;
            visibleOptions++;
            const ink = parseRgba(optStyle.color);
            const surface = effectiveBg(option);
            if (!ink || ink.a < 1 || !surface || surface.a < 1 || parseFloat(optStyle.opacity) < 1) {
              needsContrastReview = true;
              continue;
            }
            if (contrastRatio(ink, surface) < 4.5) {
              issues.push({ id: 'page-size-option-contrast', detail: 'Check enabled option text against its background.' });
              break;
            }
          }
          if (!visibleOptions) reviews.push('Inspect page size options visually.');
          else if (needsContrastReview) reviews.push('Verify page size option contrast visually.');
          if (!bg || !menu) reviews.push('Verify page size popup colors visually.');
        }
      } else reviews.push('Open page size and rerun the audit with its popup visible.');
    }
    if (gap === undefined) reviews.push('Measure page size value-to-arrow clearance visually.');
    if (gap < 8 || el.scrollWidth > el.clientWidth + 1) {
      issues.push({ id: 'page-size-spacing', detail: 'Page size at ' + Math.round(box.width) + 'px: reserve widest value, 8px gap and a separate arrow slot in the shared footer.' });
    }
  }

  // 2. Table action-column pixel alignment + pagination checks
  for (const table of document.querySelectorAll('table')) {
    const rows = [...table.querySelectorAll('tbody tr')];
    if (rows.length >= 2) {
      const byKey = new Map();
      for (const r of rows) {
        const lastCell = r.querySelector('td:last-child');
        if (!lastCell) continue;
        for (const btn of lastCell.querySelectorAll('button, a')) {
          const rect = btn.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) continue;
          const key = (btn.innerText.trim() || btn.getAttribute('aria-label') || '').toLowerCase();
          if (!key) continue;
          if (!byKey.has(key)) byKey.set(key, []);
          byKey.get(key).push(Math.round(rect.left));
        }
      }
      for (const [key, xs] of byKey.entries()) {
        if (xs.length >= 2) {
          const drift = Math.max(...xs) - Math.min(...xs);
          if (drift > 1) {
            issues.push({ id: 'table-action-drift', detail: 'action ' + key + ' drifted ' + drift + 'px across rows (x=' + xs.join(',') + ')' });
          }
        }
      }
    }

    const scope = table.closest('section, article, main, [data-table-container]') || document;
    let pagEl = scope.querySelector(pager);
    if (!pagEl && sizes.length && scope.querySelectorAll('table').length === 1) {
      let parent = sizes.find(el => scope.contains(el))?.parentElement;
      while (parent && !parent.contains(table)) {
        if (/\b\d+\s*\/\s*\d+\b/.test(parent.innerText)) {
          pagEl = parent;
          break;
        }
        parent = parent.parentElement;
      }
    }
    if (rows.length > 20 && !pagEl) {
      issues.push({ id: 'unpaginated-table', detail: 'table renders ' + rows.length + ' rows with no pagination control' });
    }
    if (rows.length > 0 && rows.length <= 10 && pagEl) {
      const pagText = (pagEl.innerText || '').trim();
      if (/\b1\s*\/\s*1\b/.test(pagText)) {
        issues.push({ id: 'mini-table-pagination', detail: 'single-page pagination bar shown for ' + rows.length + '-row table ("' + pagText.slice(0, 60) + '")' });
      }
    }
  }

  // 3. Hit-area geometry (buttons, links, tabs, switches, checkboxes, radios, summary; respects ::after/::before hit-slop & wrapping <label>)
  const minTarget = vw <= 480 ? 40 : 24;
  const smallSamples = [];
  let smallTargets = 0;
  const hitSelector = 'button, a[href], [role="tab"], [role="switch"], [role="checkbox"], [role="radio"], summary, input[type="checkbox"], input[type="radio"]';
  for (const el of new Set([...document.querySelectorAll(hitSelector), ...sizes])) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    if (el.disabled || el.getAttribute('aria-disabled') === 'true' || el.getAttribute('aria-hidden') === 'true') continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const after = getComputedStyle(el, '::after');
    const aw = parseFloat(after?.width) || 0;
    const ah = parseFloat(after?.height) || 0;
    const before = getComputedStyle(el, '::before');
    const useBefore = before && before !== cs && before.content && before.content !== 'none';
    const bw = useBefore ? (parseFloat(before.width) || 0) : 0;
    const bh = useBefore ? (parseFloat(before.height) || 0) : 0;
    let lw = 0;
    let lh = 0;
    if (el.tagName === 'INPUT') {
      const lbl = el.closest?.('label') || el.labels?.[0];
      if (lbl) {
        const lr = lbl.getBoundingClientRect();
        lw = lr.width;
        lh = lr.height;
      }
    }
    const effW = Math.round(Math.max(r.width, aw, bw, lw));
    const effH = Math.round(Math.max(r.height, ah, bh, lh));
    if (effW < minTarget || effH < minTarget) {
      smallTargets++;
      if (smallSamples.length < 6) {
        const label = (el.innerText || el.getAttribute('aria-label') || el.getAttribute('role') || el.tagName).trim().replace(/\s+/g, ' ').slice(0, 28);
        smallSamples.push(el.tagName.toLowerCase() + ' "' + label + '" ' + effW + 'x' + effH);
      }
    }
  }
  if (smallTargets > 0) {
    issues.push({ id: 'undersized-hit-targets', detail: smallTargets + ' targets <' + minTarget + 'px: ' + smallSamples.join(', ') });
  }

  // 4. Low-contrast interactive controls (catches dark-on-dark buttons & dimmed segmented tabs)
  const lowContrast = [];
  for (const el of document.querySelectorAll('button:not(:disabled), a[href], [role="tab"]:not([aria-disabled="true"])')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const txt = (el.innerText || '').trim();
    if (!txt) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const effOp = effectiveOpacity(el);
    if (effOp < 0.05) continue;
    const fg = parseRgba(cs.color);
    const bgInfo = effectiveBgInfo(el);
    if (!fg || !bgInfo.color || bgInfo.hasBgImage) continue;
    const ratio = contrastRatio(compositeOver(fg, bgInfo.color, effOp), bgInfo.color);
    if (ratio < 3.0) {
      lowContrast.push('"' + txt.replace(/\s+/g, ' ').slice(0, 24) + '" (' + ratio.toFixed(2) + ':1)');
    }
  }
  if (lowContrast.length > 0) {
    issues.push({ id: 'low-contrast-control', detail: lowContrast.length + ' controls <3.0:1 contrast: ' + lowContrast.slice(0, 5).join(', ') });
  }

  // 5. Low-contrast readable text (WCAG 2.1 AA: 4.5:1 normal, 3.0:1 large; catches washed-out dark-mode subtitles & labels)
  const lowTextSamples = [];
  let lowTextCount = 0;
  let darkAntialiasedThin = false;
  const textSelector = 'p, li, small, label, td, th, figcaption, dd, dt, h1, h2, h3, h4, h5, h6, [role="tab"], [data-muted], span';
  for (const el of document.querySelectorAll(textSelector)) {
    const r = el.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue;
    if (!hasDirectText(el)) continue;
    const txt = (el.innerText || '').trim();
    if (!txt) continue;
    if (el.getAttribute('aria-hidden') === 'true' || el.getAttribute('aria-disabled') === 'true') continue;
    if (el.closest?.('[aria-hidden="true"], [hidden], [inert], :disabled, [aria-disabled="true"], .sr-only')) continue;
    if (el.getAttribute('role') !== 'tab' && el.parentElement?.closest?.('button, a[href]')) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const effOp = effectiveOpacity(el);
    if (effOp <= 0.02) continue;
    const fg = parseRgba(cs.color);
    const bgInfo = effectiveBgInfo(el);
    if (!fg || !bgInfo.color || bgInfo.hasBgImage) continue;
    const fontSize = parseFloat(cs.fontSize) || 16;
    const fontWeight = parseInt(cs.fontWeight, 10) || 400;
    const isLarge = fontSize >= 24 || (fontSize >= 18.66 && fontWeight >= 700);
    const minRatio = isLarge ? 3.0 : 4.5;
    const ratio = contrastRatio(compositeOver(fg, bgInfo.color, effOp), bgInfo.color);
    if (ratio < minRatio) {
      lowTextCount++;
      if (lowTextSamples.length < 5) {
        lowTextSamples.push('"' + txt.replace(/\s+/g, ' ').slice(0, 26) + '" (' + ratio.toFixed(2) + ':1 < ' + minRatio.toFixed(1) + ':1)');
      }
    } else if (
      !darkAntialiasedThin &&
      ratio < 6.0 &&
      relLuminance(bgInfo.color) < 0.12 &&
      fontSize <= 14 &&
      fontWeight <= 400 &&
      cs.webkitFontSmoothing === 'antialiased'
    ) {
      darkAntialiasedThin = true;
    }
  }
  if (lowTextCount > 0) {
    issues.push({ id: 'low-contrast-text', detail: lowTextCount + ' text node(s) below WCAG AA: ' + lowTextSamples.join(', ') });
  }
  if (darkAntialiasedThin) {
    reviews.push('Dark-mode small text (<=14px, weight <=400) uses -webkit-font-smoothing: antialiased at moderate contrast; verify stroke legibility visually.');
  }

  // 6. Truncated topbar/header controls (catches ellipsis-clipped "Jump to tool..." buttons)
  const truncatedNav = [];
  for (const el of document.querySelectorAll('header button, header a, nav button, nav a')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    for (const node of [el, ...el.querySelectorAll('span')]) {
      if (node.scrollWidth > node.clientWidth + 2 && getComputedStyle(node).overflow !== 'visible') {
        const label = (node.innerText || el.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 28);
        if (label) truncatedNav.push('"' + label + '"');
        break;
      }
    }
  }
  if (truncatedNav.length > 0) {
    issues.push({ id: 'truncated-topbar-control', detail: 'clipped header label(s): ' + truncatedNav.slice(0, 4).join(', ') });
  }

  // 7. Slow/ugly native title= tooltips on interactive buttons
  const nativeTitleBtns = [...document.querySelectorAll('button[title], a[title]')].filter(
    (el) => !el.getAttribute('aria-describedby') && !el.hasAttribute('data-tooltip')
  ).length;
  if (nativeTitleBtns > 0) {
    issues.push({ id: 'native-title-tooltips', detail: nativeTitleBtns + ' buttons use native title= instead of instant Tooltip' });
  }

  // 8. Inconsistent tablist count badges
  for (const tl of document.querySelectorAll('[role="tablist"]')) {
    const tabs = [...tl.querySelectorAll('[role="tab"]')];
    if (tabs.length < 3) continue;
    const withNum = tabs.filter((t) => /\d+/.test(t.innerText)).length;
    if (withNum > 0 && withNum < tabs.length) {
      issues.push({ id: 'inconsistent-tab-counts', detail: withNum + '/' + tabs.length + ' tabs show counts' });
    }
  }

  // 9. Broken images
  const brokenImgs = [...document.querySelectorAll('img')].filter((i) => i.complete && i.naturalWidth === 0).length;
  if (brokenImgs > 0) issues.push({ id: 'broken-images', detail: brokenImgs + ' images have naturalWidth === 0' });

  // 10. Unloaded / errored @font-face webfonts (catches silent system-font/Menlo fallback in offline mockups & builds)
  if (typeof document.fonts !== 'undefined' && document.fonts && typeof document.fonts[Symbol.iterator] === 'function') {
    const byFamily = new Map();
    for (const face of document.fonts) {
      const displayName = String(face.family || '').replace(/^['"]|['"]$/g, '').trim();
      const key = displayName.toLowerCase();
      if (!key) continue;
      if (!byFamily.has(key)) byFamily.set(key, { displayName, loaded: 0, error: 0, total: 0 });
      const entry = byFamily.get(key);
      entry.total++;
      if (face.status === 'loaded') entry.loaded++;
      else if (face.status === 'error') entry.error++;
    }
    if (byFamily.size > 0) {
      const activeFamilies = new Set();
      const probeEls = document.body
        ? [document.body, ...document.querySelectorAll('h1, h2, h3, p, button, code')]
        : [...document.querySelectorAll('h1, h2, h3, p, button, code')];
      const genericFonts = new Set(['sans-serif', 'serif', 'monospace', 'cursive', 'fantasy', 'system-ui', 'ui-sans-serif', 'ui-serif', 'ui-monospace', '-apple-system', 'blinkmacsystemfont']);
      for (const el of probeEls.slice(0, 40)) {
        const fam = getComputedStyle(el)?.fontFamily || '';
        for (const token of fam.split(',').slice(0, 2)) {
          const clean = token.replace(/^['"]|['"]$/g, '').trim().toLowerCase();
          if (clean && !genericFonts.has(clean)) activeFamilies.add(clean);
        }
      }
      const badFonts = [];
      for (const [key, info] of byFamily.entries()) {
        if (info.error > 0 || (activeFamilies.has(key) && info.loaded === 0)) {
          badFonts.push(info.displayName + (info.error > 0 ? ' (error)' : ' (unloaded)'));
        }
      }
      if (badFonts.length > 0) {
        issues.push({ id: 'unloaded-webfonts', detail: 'declared webfont(s) not loaded: ' + badFonts.slice(0, 5).join(', ') });
      }
    }
  }

  // 11. In-viewport content stuck at opacity:0 (catches broken scroll-reveal / IntersectionObserver scripts)
  const stuckNodes = [];
  const stuckSamples = [];
  const revealSelector = 'section, article, main > div, h1, h2, h3, [data-reveal], [class*="reveal"]';
  for (const el of document.querySelectorAll(revealSelector)) {
    if (stuckNodes.some((ancestor) => ancestor.contains?.(el))) continue;
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 24) continue;
    const inView = r.bottom > 40 && r.top < vh - 40 && r.right > 0 && r.left < vw;
    if (!inView) continue;
    if (el.closest?.('[hidden], [aria-hidden="true"], [inert], dialog:not([open]), [popover]:not(:popover-open), [role="tooltip"], [role="dialog"][aria-hidden="true"], .sr-only')) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const ownOp = parseFloat(cs.opacity);
    if (Number.isNaN(ownOp) || ownOp > 0.02) continue;
    const hasMedia = Boolean(el.querySelector?.('img, svg, canvas, video'));
    const txt = (el.innerText || '').trim();
    if (!txt && !hasMedia) continue;
    stuckNodes.push(el);
    if (stuckSamples.length < 4) {
      stuckSamples.push(el.tagName.toLowerCase() + ' "' + (txt || 'media').replace(/\s+/g, ' ').slice(0, 24) + '"');
    }
  }
  if (stuckNodes.length > 0) {
    issues.push({ id: 'stuck-hidden-reveal', detail: stuckNodes.length + ' in-viewport element(s) stuck at opacity:0: ' + stuckSamples.join(', ') });
  }

  // 12. Hand-coded large SVG hero/banner cards relying on generic OS system fonts for headline typography
  const sysSvgFonts = new Set([
    '-apple-system', 'blinkmacsystemfont', 'segoe ui', 'helvetica', 'helvetica neue',
    'arial', 'sans-serif', 'serif', 'ui-monospace', 'sfmono-regular', 'menlo', 'consolas',
    'monospace', 'system-ui',
  ]);
  const sysSvgHits = [];
  for (const svg of document.querySelectorAll('svg')) {
    const r = svg.getBoundingClientRect();
    if (r.width < 360 || r.height < 120) continue;
    const svgCs = getComputedStyle(svg);
    if (svgCs.display === 'none' || svgCs.visibility === 'hidden') continue;
    for (const t of svg.querySelectorAll('text')) {
      const txt = (t.textContent || t.innerText || '').trim();
      if (!txt) continue;
      const tCs = getComputedStyle(t);
      const fs = parseFloat(tCs.fontSize) || 0;
      if (fs < 20) continue;
      const primary = (tCs.fontFamily || '').split(',')[0]?.replace(/^['"]|['"]$/g, '').trim().toLowerCase();
      if (primary && sysSvgFonts.has(primary)) {
        sysSvgHits.push('"' + txt.replace(/\s+/g, ' ').slice(0, 26) + '" (' + primary + ' ' + Math.round(fs) + 'px)');
        break;
      }
    }
  }
  if (sysSvgHits.length > 0) {
    issues.push({ id: 'svg-system-font-hero', detail: sysSvgHits.length + ' large SVG hero/banner(s) use generic system font headlines: ' + sysSvgHits.slice(0, 3).join(', ') });
  }

  // 13. Art marked data-must-see="name" that is hidden, shifted out of view, or covered (opt-in, reviews only)
  const marked = [...document.querySelectorAll('[data-must-see]')];
  if (marked.length > 0) {
    // Background art is usually pointer-events:none, which hit testing skips.
    const hittable = new CSSStyleSheet();
    hittable.replaceSync('* { pointer-events: auto !important; }');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, hittable];
    try {
      for (const el of marked) {
        const name = el.getAttribute('data-must-see') || el.tagName.toLowerCase();
        const art = el.closest('svg') ? el : el.querySelector('svg, img, canvas, video') || el;
        const drawing = art !== el || el.closest('svg') !== null;
        const r = art.getBoundingClientRect();
        if (!r.width || !r.height || getComputedStyle(art).visibility === 'hidden' || effectiveOpacity(art) < 0.05) {
          reviews.push('Marked art "' + name + '" is hidden; confirm that this state should not show it.');
          continue;
        }
        let seen = 0;
        let total = 0;
        for (let i = 0; i < 100; i++) {
          const x = r.left + r.width * ((i % 10) + 0.5) / 10;
          const y = r.top + r.height * (Math.floor(i / 10) + 0.5) / 10;
          if (y < 0 || y >= vh) continue;
          const inside = x >= 0 && x < vw;
          let hit = false;
          let covered = false;
          for (const top of inside ? document.elementsFromPoint(x, y) : []) {
            hit = top === art || (drawing && art.contains(top));
            // Reaching the shape's own <svg> means this point is a gap in the shape.
            if (hit || (top.tagName === 'svg' && top.contains(art))) break;
            const fill = parseRgba(getComputedStyle(top).backgroundColor);
            covered = /^(?:IMG|VIDEO|CANVAS)$/.test(top.tagName) || (fill !== null && fill.a >= 0.9);
            if (covered && effectiveOpacity(top) >= 0.9) break;
            covered = false;
          }
          if (inside && !hit && !covered && art.ownerSVGElement) continue;
          total++;
          if (hit) seen++;
        }
        if (total === 0) {
          reviews.push('Scroll marked art "' + name + '" into view and rerun the audit.');
        } else if (seen / total < 0.5) {
          reviews.push('Only ' + Math.round(100 * seen / total) + '% of marked art "' + name + '" is visible; check for a shift, clipping or content covering it.');
        }
      }
    } finally {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== hittable);
    }
  }

  // 14. CSS images that do not load. A failed mask hides the whole element, text included.
  const cssImages = new Map();
  for (const el of document.querySelectorAll('*')) {
    if (!el.getClientRects().length) continue;
    for (const pseudo of ['', '::before', '::after']) {
      const cs = getComputedStyle(el, pseudo || null);
      if (cs.visibility === 'hidden' || (pseudo && (cs.content === 'none' || cs.content === 'normal'))) continue;
      for (const prop of ['mask-image', '-webkit-mask-box-image-source', 'background-image', 'border-image-source']) {
        const value = cs.getPropertyValue(prop) || '';
        // image-set() may list formats this browser never requests.
        if (value.includes('image-set(')) continue;
        for (const m of value.matchAll(/url\("((?:[^"\\]|\\.)*)"\)/g)) {
          const url = m[1].replace(/\\(.)/g, '$1');
          if (url.startsWith('#')) continue;
          const mask = prop.includes('mask');
          const key = mask + url;
          if (!cssImages.has(key)) {
            const cls = typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : '';
            cssImages.set(key, { url, mask, where: prop + ' on ' + el.tagName.toLowerCase() + cls + pseudo });
          }
        }
      }
    }
  }
  const imageStates = await Promise.all([...cssImages.values()].map(({ url, mask, where }) => new Promise((done) => {
    const img = new Image();
    // Browsers fetch masks with CORS, so a mask can fail where a background loads.
    if (mask) img.crossOrigin = 'anonymous';
    img.onload = () => done(null);
    img.onerror = () => done({ where, failed: true });
    setTimeout(() => done({ where, failed: false }), 5000);
    img.src = url;
  })));
  const brokenCssImages = imageStates.filter((state) => state?.failed).map((state) => state.where);
  if (brokenCssImages.length > 0) {
    issues.push({ id: 'unloaded-css-image', detail: brokenCssImages.length + ' CSS image URL(s) do not load: ' + brokenCssImages.slice(0, 5).join(', ') });
  }
  const slowCssImages = imageStates.filter((state) => state && !state.failed).map((state) => state.where);
  if (slowCssImages.length > 0) reviews.push('CSS image still loading after 5s: ' + slowCssImages.slice(0, 5).join(', '));

  // 15. Theme colors set on the app shell do not reach menus mounted on <body>.
  const shellMain = [...document.querySelectorAll('main, [role="main"]')].find((el) => el.getClientRects().length);
  let shell = shellMain;
  while (shell && shell.parentElement && shell.parentElement !== document.body) shell = shell.parentElement;
  const colorVars = new Set();
  const seenSheets = new WeakSet();
  const collect = (rules) => {
    for (const rule of rules) {
      for (const name of rule.style || []) if (name.startsWith('--')) colorVars.add(name);
      if (rule.cssRules) collect(rule.cssRules);
      if (rule.styleSheet && !seenSheets.has(rule.styleSheet)) {
        seenSheets.add(rule.styleSheet);
        try { if (rule.styleSheet.cssRules) collect(rule.styleSheet.cssRules); } catch { /* cross-origin import */ }
      }
    }
  };
  if (shell) {
    for (const sheet of document.styleSheets || []) {
      if (seenSheets.has(sheet)) continue;
      seenSheets.add(sheet);
      // Cross-origin sheets refuse access.
      try { collect(sheet.cssRules); } catch { /* unreadable */ }
    }
  }
  const isColor = (v) => CSS.supports('color', v) || CSS.supports('color', 'hsl(' + v + ')');
  const themeGap = (outside) => {
    const a = getComputedStyle(shellMain);
    const b = getComputedStyle(outside);
    return [...colorVars].filter((name) => {
      const inShell = a.getPropertyValue(name).trim();
      const other = b.getPropertyValue(name).trim();
      return inShell && other && inShell !== other && isColor(inShell) && isColor(other);
    });
  };
  if (colorVars.size) {
    const popups = [...document.querySelectorAll('[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], dialog[open]')]
      .filter((el) => el.getClientRects().length && !shell.contains(el));
    const leaked = new Set(popups.flatMap(themeGap));
    if (leaked.size) {
      issues.push({ id: 'portal-theme-mismatch', detail: 'open popup outside the app shell uses other theme values: ' + [...leaked].slice(0, 5).join(', ') + '. Set the theme class on <html>.' });
    } else if (!popups.length) {
      const gap = themeGap(document.body);
      if (gap.length) reviews.push('Theme colors differ between the app shell and <body> (' + gap.slice(0, 4).join(', ') + '). Open each portalled menu and dialog and rerun.');
    }
  }

  // 16. Indistinguishable active state in segmented toggles, tabs, and radiogroups (gray-on-gray active pills)
  const colorDelta = (c1, c2) => (c1 && c2 ? Math.hypot(c1.r - c2.r, c1.g - c2.g, c1.b - c2.b) : 0);
  const chroma = (c) => (c ? Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) : 0);
  const isVisibleBox = (el) => {
    const r = el.getBoundingClientRect();
    if (!r || r.width <= 1 || r.height <= 1) return false;
    const cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden' && effectiveOpacity(el) >= 0.05;
  };
  const visibleBorderSides = (cs) => {
    const sides = [];
    for (const side of ['Top', 'Right', 'Bottom', 'Left']) {
      const w = parseFloat(cs['border' + side + 'Width']) || 0;
      const st = cs['border' + side + 'Style'] || '';
      const col = parseRgba(cs['border' + side + 'Color']);
      if (w >= 1 && st && st !== 'none' && st !== 'hidden' && col && col.a >= 0.25) {
        sides.push({ side, w, col });
      }
    }
    return sides;
  };
  const isBgDistinct = (c1, c2) => Boolean(c1 && c2 && (contrastRatio(c1, c2) >= 1.35 || colorDelta(c1, c2) >= 35));
  const colorKey = (c) => Math.round(c.r) + ',' + Math.round(c.g) + ',' + Math.round(c.b);
  const rootDefaultBg = () => {
    const scheme = (getComputedStyle(document.documentElement)?.colorScheme || '').toLowerCase();
    const darkOnly = scheme.includes('dark') && !scheme.includes('light');
    const darkBoth = scheme.includes('dark') && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
    return darkOnly || darkBoth ? { r: 18, g: 18, b: 18, a: 1 } : { r: 255, g: 255, b: 255, a: 1 };
  };
  const splitTopCommas = (str) => {
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < str.length; i++) {
      if (str[i] === '(') depth++;
      else if (str[i] === ')') depth = Math.max(0, depth - 1);
      else if (str[i] === ',' && depth === 0) {
        parts.push(str.slice(start, i).trim());
        start = i + 1;
      }
    }
    const tail = str.slice(start).trim();
    if (tail) parts.push(tail);
    return parts;
  };
  const visibleShadowSigs = (cs, refBg) => {
    const raw = cs.boxShadow || '';
    if (!raw || raw === 'none') return [];
    const sigs = [];
    for (const part of splitTopCommas(raw)) {
      const colMatch = part.match(/(?:rgba?|hsla?|oklch|oklab|color)\([^)]*\)/i);
      const col = colMatch ? parseRgba(colMatch[0]) : null;
      if (!col || col.a < 0.25) continue;
      const eff = refBg ? compositeOver(col, refBg) : col;
      if (refBg && !isBgDistinct(eff, refBg)) continue;
      const lens = [...part.replace(/(?:rgba?|hsla?|oklch|oklab|color)\([^)]*\)/gi, '').matchAll(/-?[\d.]+px/g)].map((m) => parseFloat(m[0]));
      if (!lens.some((v) => Math.abs(v) >= 1.5)) continue;
      sigs.push((/\binset\b/.test(part) ? 'in:' : '') + colorKey(eff) + ':' + lens.map((v) => Math.round(v * 2) / 2).join(','));
    }
    return sigs;
  };
  const visibleOutlineSig = (cs, refBg) => {
    const st = cs.outlineStyle || '';
    const w = parseFloat(cs.outlineWidth) || 0;
    const col = parseRgba(cs.outlineColor);
    if (!st || st === 'none' || st === 'hidden' || w < 1.5 || !col || col.a < 0.25) return '';
    const eff = refBg ? compositeOver(col, refBg) : col;
    if (refBg && !isBgDistinct(eff, refBg)) return '';
    return colorKey(eff) + ':' + Math.round(w * 2) / 2;
  };
  const isZeroScaled = (cs) => {
    const sc = (cs.scale || '').trim();
    if (sc && sc !== 'none') {
      const nums = sc.split(/\s+/).map(parseFloat).filter((n) => !Number.isNaN(n));
      if (nums.some((n) => Math.abs(n) < 0.05)) return true;
    }
    const tf = cs.transform || '';
    const m2 = tf.match(/^matrix\(([^)]+)\)/);
    if (m2) {
      const n = m2[1].split(',').map((s) => parseFloat(s.trim()));
      if (n.length >= 4 && (Math.hypot(n[0], n[1]) < 0.05 || Math.hypot(n[2], n[3]) < 0.05)) return true;
    }
    const m3 = tf.match(/^matrix3d\(([^)]+)\)/);
    if (m3) {
      const n = m3[1].split(',').map((s) => parseFloat(s.trim()));
      if (n.length >= 8 && (Math.hypot(n[0], n[1], n[2]) < 0.05 || Math.hypot(n[4], n[5], n[6]) < 0.05)) return true;
    }
    return false;
  };
  const pseudoSig = (el, elCs, pseudo, refBg) => {
    const pcs = getComputedStyle(el, pseudo);
    if (!pcs || pcs === elCs || !pcs.content || pcs.content === 'none' || pcs.content === 'normal') return '';
    if (pcs.display === 'none' || pcs.visibility === 'hidden') return '';
    const pOp = pcs.opacity !== undefined ? parseFloat(pcs.opacity) : 1;
    if (Number.isNaN(pOp) || pOp < 0.05 || isZeroScaled(pcs)) return '';
    const pw = parseFloat(pcs.width) || 0;
    const ph = parseFloat(pcs.height) || 0;
    const pbg = parseRgba(pcs.backgroundColor);
    if (pw >= 1 && ph >= 1 && (pw >= 2 || ph >= 2) && pbg && pbg.a * pOp >= 0.05) {
      const eff = refBg ? compositeOver(pbg, refBg, pOp) : pbg;
      if (!refBg || isBgDistinct(eff, refBg)) return 'bg:' + colorKey(eff);
    }
    const sides = visibleBorderSides(pcs)
      .map((s) => ({ ...s, eff: refBg ? compositeOver(s.col, refBg, pOp) : s.col, effAlpha: s.col.a * pOp }))
      .filter((s) => s.effAlpha >= 0.05 && (!refBg || isBgDistinct(s.eff, refBg)));
    if (sides.length > 0) return 'bd:' + sides.map((s) => s.side + ':' + colorKey(s.eff) + ':' + s.w).join(',');
    return '';
  };
  const hasDistinctInnerIndicator = (activeEl, inactiveEl, aBg, iBg) => {
    const collectBoxes = (root, refBg) => {
      const rootText = (root.innerText || '').trim();
      const parts = [];
      for (const node of root.querySelectorAll?.('span, i, div') || []) {
        const innerBtn = node.closest?.('button, a[href]');
        if (innerBtn && innerBtn !== root && root.contains?.(innerBtn)) continue;
        if (!isVisibleBox(node)) continue;
        const nodeText = (node.innerText || '').trim();
        // Skip sub-label count/status badges so they never mask a washed-out tab, while allowing full-label inner pills.
        if (nodeText.length > 0 && (nodeText.length < rootText.length || /^\d+[+]?$/.test(nodeText))) continue;
        const ncs = getComputedStyle(node);
        const bg = parseRgba(ncs.backgroundColor);
        const eff = bg && refBg ? compositeOver(bg, refBg, effectiveOpacity(node)) : bg;
        if (bg && bg.a * effectiveOpacity(node) >= 0.25 && (!refBg || isBgDistinct(eff, refBg))) {
          parts.push('bg:' + colorKey(eff));
        }
      }
      return parts.join('|');
    };
    const aBox = collectBoxes(activeEl, iBg);
    const iBox = collectBoxes(inactiveEl, iBg);
    if (aBox && aBox !== iBox) return true;

    const collectSvg = (root, ownBg) => {
      let hasShape = false;
      let hasFilled = false;
      const colors = [];
      for (const node of root.querySelectorAll?.('svg circle, svg ellipse, svg path, svg rect, svg polygon, svg polyline, svg line') || []) {
        const innerBtn = node.closest?.('button, a[href]');
        if (innerBtn && innerBtn !== root && root.contains?.(innerBtn)) continue;
        const r = node.getBoundingClientRect();
        const ncs = getComputedStyle(node);
        const op = effectiveOpacity(node);
        if (!r || ncs.display === 'none' || ncs.visibility === 'hidden' || op < 0.05) continue;
        // Horizontal/vertical SVG <line>/<path> elements have 0 height or 0 width in getBoundingClientRect().
        if (r.width <= 1 && r.height <= 1) continue;
        const fill = parseRgba(ncs.fill);
        if (fill && fill.a * op >= 0.35) {
          const eff = ownBg ? compositeOver(fill, ownBg, op) : fill;
          if (!ownBg || isBgDistinct(eff, ownBg)) {
            hasShape = true;
            hasFilled = true;
            colors.push(eff);
          }
        }
        const stroke = parseRgba(ncs.stroke);
        const sw = parseFloat(ncs.strokeWidth) || 0;
        if (stroke && stroke.a * op >= 0.35 && sw > 0) {
          const eff = ownBg ? compositeOver(stroke, ownBg, op) : stroke;
          if (!ownBg || isBgDistinct(eff, ownBg)) {
            hasShape = true;
            colors.push(eff);
          }
        }
      }
      return { hasShape, hasFilled, colors };
    };
    const aSvg = collectSvg(activeEl, aBg);
    const iSvg = collectSvg(inactiveEl, iBg);
    if (aSvg.hasShape && !iSvg.hasShape) return true;
    if (aSvg.hasFilled && !iSvg.hasFilled) return true;
    if (aSvg.colors.length > 0 && iSvg.colors.length > 0) {
      return aSvg.colors.some((ac) =>
        iSvg.colors.every((ic) => (chroma(ac) - chroma(ic) >= 45 && colorDelta(ac, ic) >= 45) || contrastRatio(ac, ic) >= 3.0)
      );
    }
    return false;
  };
  const hasSiblingIndicator = (container, activeEl, inactiveEls, refBg) => {
    if (!container || !container.querySelectorAll) return false;
    const ar = activeEl.getBoundingClientRect();
    const ir = inactiveEls[0]?.getBoundingClientRect();
    const vertical = Boolean(ir && Math.abs(ir.top - ar.top) > Math.abs(ir.left - ar.left));
    const memberSet = new Set([activeEl, ...inactiveEls]);
    for (const node of container.querySelectorAll('*')) {
      if (memberSet.has(node) || [...memberSet].some((m) => m.contains?.(node) || node.contains?.(m))) continue;
      if (!isVisibleBox(node)) continue;
      const ncs = getComputedStyle(node);
      if (!/^(?:absolute|fixed)$/.test(ncs.position || '')) continue;
      const nbg = parseRgba(ncs.backgroundColor);
      const nbgOk = Boolean(nbg && nbg.a >= 0.25 && (!refBg || isBgDistinct(compositeOver(nbg, refBg), refBg)));
      const nbdOk = visibleBorderSides(ncs).some((s) => !refBg || isBgDistinct(compositeOver(s.col, refBg), refBg));
      if (!nbgOk && !nbdOk) continue;
      const nr = node.getBoundingClientRect();
      const overlaps = vertical
        ? (r) => nr.right > r.left - 4 && nr.left < r.right + 4 && nr.bottom > r.top + 1 && nr.top < r.bottom - 1
        : (r) => nr.right > r.left + 1 && nr.left < r.right - 1 && nr.bottom > r.top - 4 && nr.top < r.bottom + 4;
      if (overlaps(ar) && inactiveEls.every((inEl) => !overlaps(inEl.getBoundingClientRect()))) return true;
    }
    return false;
  };
  const isActiveOption = (el) =>
    el.getAttribute('aria-selected') === 'true' ||
    el.getAttribute('aria-pressed') === 'true' ||
    el.getAttribute('aria-checked') === 'true' ||
    el.getAttribute('data-state') === 'active' ||
    el.getAttribute('data-state') === 'on';
  const isInactiveOption = (el) =>
    el.getAttribute('aria-selected') === 'false' ||
    el.getAttribute('aria-pressed') === 'false' ||
    el.getAttribute('aria-checked') === 'false' ||
    el.getAttribute('data-state') === 'inactive' ||
    el.getAttribute('data-state') === 'off';

  const groupMap = new Map();
  for (const grp of document.querySelectorAll('[role="tablist"], [role="radiogroup"]')) {
    const rawItems = [...(grp.querySelectorAll?.('[role="tab"], [role="radio"], button') || [])].filter(isVisibleBox);
    const role = grp.getAttribute?.('role');
    const roleItems = role === 'tablist'
      ? rawItems.filter((el) => el.getAttribute?.('role') === 'tab')
      : role === 'radiogroup'
        ? rawItems.filter((el) => el.getAttribute?.('role') === 'radio')
        : [];
    const candidates = roleItems.length >= 2 ? roleItems : rawItems;
    const items = candidates.filter((el) => !candidates.some((other) => other !== el && other.contains?.(el)));
    if (items.length >= 2) groupMap.set(grp, items);
  }
  for (const btn of document.querySelectorAll('button[aria-pressed], button[data-state="active"], button[data-state="inactive"], button[data-state="on"], button[data-state="off"]')) {
    if (!isVisibleBox(btn) || !btn.parentElement) continue;
    const parent = btn.parentElement;
    if (groupMap.has(parent)) continue;
    const siblings = [...(parent.children || [])].filter(
      (c) => c.tagName === 'BUTTON' && isVisibleBox(c) && (isActiveOption(c) || isInactiveOption(c))
    );
    if (siblings.length >= 2) groupMap.set(parent, siblings);
  }

  const weakActive = [];
  for (const [container, items] of groupMap.entries()) {
    const actives = items.filter(isActiveOption);
    const inactives = items.filter(isInactiveOption);
    if (actives.length !== 1 || inactives.length < 1) continue;
    const active = actives[0];
    const inactive = inactives[0];
    const acs = getComputedStyle(active);
    const ics = getComputedStyle(inactive);
    const rootBg = rootDefaultBg();
    const aBgInfo = effectiveBgInfo(active, false, rootBg);
    const iBgInfo = effectiveBgInfo(inactive, false, rootBg);
    if (aBgInfo.hasBgImage || iBgInfo.hasBgImage) continue;
    const aBg = aBgInfo.color || rootBg;
    const iBg = iBgInfo.color || rootBg;
    const rawAFg = parseRgba(acs.color);
    const rawIFg = parseRgba(ics.color);
    const aFg = rawAFg ? compositeOver(rawAFg, aBg, effectiveOpacity(active)) : null;
    const iFg = rawIFg ? compositeOver(rawIFg, iBg, effectiveOpacity(inactive)) : null;
    const bgDistinct = isBgDistinct(aBg, iBg);
    const aSides = visibleBorderSides(acs);
    const iSides = visibleBorderSides(ics);
    const borderDistinct = aSides.some((as) => {
      const effA = compositeOver(as.col, iBg);
      if (!isBgDistinct(effA, iBg)) return false;
      const match = iSides.find((is) => is.side === as.side);
      if (!match) return true;
      const effI = compositeOver(match.col, iBg);
      return as.w - match.w >= 1 || isBgDistinct(effA, effI);
    });
    const aShadows = visibleShadowSigs(acs, iBg);
    const iShadows = new Set(visibleShadowSigs(ics, iBg));
    const shadowDistinct = aShadows.some((s) => !iShadows.has(s));
    const aOutline = visibleOutlineSig(acs, iBg);
    const outlineDistinct = Boolean(aOutline && aOutline !== visibleOutlineSig(ics, iBg));
    const underlineDistinct = Boolean(
      (acs.textDecorationLine || '').includes('underline') && !(ics.textDecorationLine || '').includes('underline')
    );
    const aWeight = parseInt(acs.fontWeight, 10) || 400;
    const iWeight = parseInt(ics.fontWeight, 10) || 400;
    const fgDistinct = Boolean(
      aFg && iFg && (
        (chroma(aFg) - chroma(iFg) >= 45 && colorDelta(aFg, iFg) >= 45) ||
        (aWeight - iWeight >= 200 && contrastRatio(aFg, iFg) >= 2.0)
      )
    );
    const pseudoDistinct = ['::before', '::after'].some((p) => {
      const aP = pseudoSig(active, acs, p, iBg);
      return Boolean(aP && aP !== pseudoSig(inactive, ics, p, iBg));
    });
    const indicatorDistinct = hasSiblingIndicator(container, active, inactives, iBg);
    const innerDistinct = hasDistinctInnerIndicator(active, inactive, aBg, iBg);
    if (!bgDistinct && !borderDistinct && !shadowDistinct && !outlineDistinct && !underlineDistinct && !fgDistinct && !pseudoDistinct && !indicatorDistinct && !innerDistinct) {
      const aLbl = (active.innerText || active.getAttribute('aria-label') || 'active').trim().replace(/\s+/g, ' ').slice(0, 20);
      const iLbl = (inactive.innerText || inactive.getAttribute('aria-label') || 'inactive').trim().replace(/\s+/g, ' ').slice(0, 20);
      weakActive.push('"' + aLbl + '" vs "' + iLbl + '"');
    }
  }
  if (weakActive.length > 0) {
    issues.push({ id: 'indistinguishable-active-control', detail: weakActive.length + ' active toggle/tab(s) lack clear visual separation from inactive siblings: ' + weakActive.slice(0, 4).join(', ') });
  }

  // 17. Monospace tracked-uppercase UI chrome ("mecha" AI template labels outside code/tables)
  const monoFontRe = /\b(?:mono|monospace|ui-monospace|jetbrains|fira\s*code|ibm\s*plex\s*mono|geist\s*mono|space\s*mono|roboto\s*mono|source\s*code|menlo|consolas|courier|sfmono)\b/i;
  const codeLikeTextRe = /^(?:\$\s|npm\s|pnpm\s|bun\s|pip\s|uv\s|npx\s|git\s|curl\s|https?:\/\/|\/[a-z0-9_-]|0x[0-9a-f]+|v?\d+\.\d+|cmd\s*\+|ctrl\s*\+|⌘)/i;
  const monoChromeHits = [];
  const monoSeenText = new Set();
  const monoMatchedNodes = [];
  for (const el of document.querySelectorAll('h1, h2, h3, h4, h5, h6, p, span, a, button, li, dt, label, small, figcaption, div')) {
    if (!isVisibleBox(el)) continue;
    if (el.closest?.('code, pre, kbd, samp, var, table, [role="table"], [role="grid"], [role="treegrid"], textarea, input, select, svg, [aria-hidden="true"], [hidden], [inert], .sr-only')) continue;
    if (monoMatchedNodes.some((n) => n.contains?.(el) || el.contains?.(n))) continue;
    const ownText = el.childNodes
      ? [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent || '').join(' ').trim().replace(/\s+/g, ' ')
      : (el.innerText || '').trim().replace(/\s+/g, ' ');
    if (!ownText) continue;
    const letters = (ownText.match(/[A-Za-z]/g) || []).length;
    if (letters < 5 || codeLikeTextRe.test(ownText) || /\(\)|::|--[a-z]/.test(ownText)) continue;
    const cs = getComputedStyle(el);
    const primaryFont = ((cs.fontFamily || '').split(',')[0] || '').replace(/_/g, ' ');
    if (!monoFontRe.test(primaryFont)) continue;
    const fs = parseFloat(cs.fontSize) || 14;
    const ls = parseFloat(cs.letterSpacing) || 0;
    const isUpper = cs.textTransform === 'uppercase' || (ownText === ownText.toUpperCase() && ownText !== ownText.toLowerCase());
    if (!isUpper || ls < fs * 0.06) continue;
    const key = ownText.toLowerCase().slice(0, 48);
    if (monoSeenText.has(key)) continue;
    monoSeenText.add(key);
    monoMatchedNodes.push(el);
    monoChromeHits.push('"' + ownText.slice(0, 26) + '"');
  }
  if (monoChromeHits.length >= 3) {
    issues.push({
      id: 'mono-ui-chrome',
      detail: monoChromeHits.length + ' UI labels use uppercase tracked monospace outside code/data (use proportional sans for eyebrows, kickers and chrome): ' + monoChromeHits.slice(0, 4).join(', '),
    });
  }

  // 18. HTML badge/pill jargon clouds (>= 6 horizontally-packed static pill chips inside one card/container)
  const pillClouds = [];
  const pillCloudNodes = [];
  const isPillContainerSkip = (el) =>
    /^(?:NAV|HEADER|FOOTER|TABLE)$/.test(el.tagName) ||
    /^(?:tablist|radiogroup|listbox|menu|menubar|toolbar)$/.test(el.getAttribute?.('role') || '') ||
    Boolean(el.closest?.('nav, header, footer, table, [role="tablist"], [role="radiogroup"], [role="listbox"], [role="menu"]'));
  const interactiveRoleRe = /^(?:button|checkbox|radio|switch|option|tab|menuitem|link)$/i;
  const rootBgForPills = rootDefaultBg();
  for (const container of document.querySelectorAll('div, ul, section, article, aside')) {
    if (!isVisibleBox(container) || isPillContainerSkip(container)) continue;
    const kids = [...(container.children || [])];
    if (kids.length < 6) continue;
    const cRect = container.getBoundingClientRect();
    const pBg = effectiveBgInfo(container, false, rootBgForPills).color || rootBgForPills;
    const pills = [];
    for (const rawChild of kids) {
      if (!isVisibleBox(rawChild)) continue;
      if (/^(?:BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(rawChild.tagName)) continue;
      if (interactiveRoleRe.test(rawChild.getAttribute?.('role') || '')) continue;
      if (rawChild.querySelector?.('a[href], button, input, select, textarea, [role="button"], [role="checkbox"], [role="option"]')) continue;
      // Support semantic <ul><li><span class="badge">...</span></li></ul> pill clouds too
      const child = rawChild.tagName === 'LI' && rawChild.children?.length === 1 && isVisibleBox(rawChild.children[0])
        ? rawChild.children[0]
        : rawChild;
      if (/^(?:BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(child.tagName) || interactiveRoleRe.test(child.getAttribute?.('role') || '')) continue;
      const r = child.getBoundingClientRect();
      if (r.height < 16 || r.height > 44 || r.width < 24 || r.width > 340) continue;
      const txt = (child.innerText || child.textContent || '').trim().replace(/\s+/g, ' ');
      if (txt.length < 2 || txt.length > 44) continue;
      const cs = getComputedStyle(child);
      const radius = parseFloat(cs.borderTopLeftRadius) || 0;
      if (radius < 6) continue;
      const hasBorder = visibleBorderSides(cs).length >= 2;
      const rawBg = parseRgba(cs.backgroundColor);
      const hasTintBg = Boolean(rawBg && rawBg.a >= 0.06 && colorDelta(compositeOver(rawBg, pBg), pBg) >= 12);
      if (!hasBorder && !hasTintBg) continue;
      pills.push({ txt: txt.slice(0, 22), rect: r });
    }
    if (pills.length >= 6 && !pillCloudNodes.some((n) => n.contains?.(container) || container.contains?.(n))) {
      // Distinguish horizontal badge clouds from stacked vertical mobile lists
      let sharedRow = false;
      for (let i = 0; i < pills.length && !sharedRow; i++) {
        for (let j = i + 1; j < pills.length; j++) {
          if (Math.abs(pills[i].rect.top - pills[j].rect.top) < 12) { sharedRow = true; break; }
        }
      }
      const narrowChips = cRect.width > 0 && pills.filter((p) => p.rect.width < cRect.width * 0.65).length >= 6;
      if (!sharedRow && !narrowChips) continue;
      pillCloudNodes.push(container);
      pillClouds.push(pills.length + ' pills (' + pills.slice(0, 3).map((p) => p.txt).join(', ') + '...)');
    }
  }
  if (pillClouds.length > 0) {
    issues.push({
      id: 'html-pill-cloud',
      detail: pillClouds.length + ' container(s) pack 6+ static badge pills (trim to <=4-5 buyer-facing highlights or move deep specs to docs): ' + pillClouds.slice(0, 3).join('; '),
    });
  }

  // OS preference can differ from the app. Leave midtones and image-backed surfaces for review.
  const main = [...document.querySelectorAll('main, [role="main"]')].find(el =>
    el.getBoundingClientRect().width && getComputedStyle(el).visibility === 'visible' && effectiveOpacity(el));
  const background = effectiveBgInfo(main || document.body, true).color;
  const luminance = background ? relLuminance(background) : NaN;
  const surface = luminance >= 0.5 ? 'light' : luminance <= 0.18 ? 'dark' : 'unknown';
  return { path: location.pathname, vw, surface, pass: issues.length === 0, issues, reviews };
}

export const DOM_AUDIT_IIFE = `(${runDomAuditInBrowser.toString()})()`;

async function runSelfTest() {
  // Minimal synthetic DOM harness proving real past visual defects fail loud
  function makeEl({
    tag = 'BUTTON', text = '', rect = { left: 0, top: 100, right: 80, bottom: 132, width: 80, height: 32 },
    style = { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(15, 23, 42)', opacity: '1', overflow: 'visible', fontSize: '14px', fontWeight: '400', fontFamily: 'Manrope, sans-serif' },
    afterStyle = { width: '0px', height: '0px' }, attrs = {}, parent = null,
    scrollWidth = 80, clientWidth = 80, children = {}, domChildren = [],
  } = {}) {
    return {
      nodeType: 1,
      tagName: tag,
      innerText: text,
      parentElement: parent,
      children: domChildren,
      scrollWidth,
      clientWidth,
      _style: style,
      _afterStyle: afterStyle,
      getBoundingClientRect: () => rect,
      getAttribute: (k) => (k in attrs ? attrs[k] : null),
      hasAttribute: (k) => k in attrs,
      closest: () => null,
      contains: () => false,
      querySelector: (sel) => (children[sel] || [])[0] || null,
      querySelectorAll: (sel) => children[sel] || [],
    };
  }

  const darkHero = makeEl({ tag: 'DIV', style: { backgroundColor: 'rgb(15, 23, 42)', color: 'rgb(248, 250, 252)', opacity: '1', fontSize: '14px', fontWeight: '400', fontFamily: 'Manrope, sans-serif' } });
  const badContrastBtn = makeEl({
    tag: 'BUTTON', text: 'Expand JSON', parent: darkHero,
    style: { backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(51, 65, 85)', opacity: '1', overflow: 'visible', fontSize: '14px', fontWeight: '500', fontFamily: 'Manrope, sans-serif' },
  });
  const lowContrastSubtitle = makeEl({
    tag: 'P', text: 'Executed trades and PnL', parent: darkHero,
    style: { backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(96, 108, 128)', opacity: '1', overflow: 'visible', fontSize: '13px', fontWeight: '400', fontFamily: 'Urbanist, sans-serif' },
  });
  const fixedWrap = makeEl({ tag: 'DIV', style: { backgroundColor: 'rgba(0, 0, 0, 0)', opacity: '1' } });
  const fixedBackdrop = makeEl({
    tag: 'DIV', parent: fixedWrap, rect: { left: 0, top: 0, right: 1440, bottom: 900, width: 1440, height: 900 },
    style: { position: 'fixed', zIndex: '-1', backgroundColor: 'rgb(15, 23, 42)', opacity: '1', visibility: 'visible', display: 'block' },
  });
  const fixedCaption = makeEl({
    tag: 'P', text: 'Over fixed dark backdrop', parent: fixedWrap, rect: { left: 20, top: 2000, right: 220, bottom: 2024, width: 200, height: 24 },
    style: { position: 'static', backgroundColor: 'rgba(0, 0, 0, 0)', color: 'rgb(248, 250, 252)', opacity: '1', overflow: 'visible', fontSize: '16px', fontWeight: '400', fontFamily: 'Manrope, sans-serif' },
  });
  fixedWrap.children = [fixedBackdrop, fixedCaption];
  const tinyLink = makeEl({
    tag: 'A', text: 'Logs', rect: { left: 1200, top: 10, right: 1237, bottom: 26, width: 37, height: 16 },
    style: { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(15, 23, 42)', opacity: '1', overflow: 'visible', fontSize: '14px', fontWeight: '400', fontFamily: 'Manrope, sans-serif' },
  });
  const tinySwitch = makeEl({
    tag: 'BUTTON', text: '', attrs: { role: 'switch', 'aria-label': 'Auto refresh' },
    rect: { left: 20, top: 80, right: 42, bottom: 100, width: 22, height: 20 },
    style: { backgroundColor: 'rgb(15, 23, 42)', color: 'rgb(248, 250, 252)', opacity: '1', overflow: 'visible' },
  });
  const stuckReveal = makeEl({
    tag: 'SECTION', text: 'Flagship case studies',
    rect: { left: 0, top: 200, right: 600, bottom: 500, width: 600, height: 300 },
    style: { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(15, 23, 42)', opacity: '0', display: 'block', visibility: 'visible' },
  });
  const svgHeroText = makeEl({
    tag: 'TEXT', text: 'Generic SVG Headline',
    style: { fontSize: '30px', fontFamily: '-apple-system, BlinkMacSystemFont, sans-serif', display: 'block', visibility: 'visible' },
  });
  const svgHero = makeEl({
    tag: 'SVG',
    rect: { left: 0, top: 0, right: 980, bottom: 254, width: 980, height: 254 },
    style: { display: 'block', visibility: 'visible' },
    children: { text: [svgHeroText] },
  });
  const clippedSpan = makeEl({
    tag: 'SPAN', text: 'Jump to tool...', scrollWidth: 112, clientWidth: 74,
    style: { backgroundColor: 'rgba(0,0,0,0)', color: 'rgb(15,23,42)', opacity: '1', overflow: 'hidden', fontSize: '14px', fontWeight: '400' },
  });
  const topBtn = makeEl({
    tag: 'BUTTON', text: 'Jump to tool...', rect: { left: 800, top: 10, right: 896, bottom: 42, width: 96, height: 32 },
    children: { span: [clippedSpan] },
  });
  const pagEl = makeEl({ tag: 'NAV', text: 'Showing 1-2 of 2 Rows 10 1 / 1' });
  const miniRow1 = makeEl({ tag: 'TR' });
  const miniRow2 = makeEl({ tag: 'TR' });
  const miniTable = makeEl({ tag: 'TABLE', children: { 'tbody tr': [miniRow1, miniRow2] } });
  const weakActiveTab = makeEl({
    tag: 'BUTTON', text: 'Board', attrs: { role: 'tab', 'aria-selected': 'true' },
    style: { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(24, 24, 27)', opacity: '1', fontSize: '13px', fontWeight: '500' },
  });
  const weakInactiveTab = makeEl({
    tag: 'BUTTON', text: 'List', attrs: { role: 'tab', 'aria-selected': 'false' },
    style: { backgroundColor: 'rgb(244, 244, 245)', color: 'rgb(82, 82, 91)', opacity: '1', fontSize: '13px', fontWeight: '500' },
  });
  const weakTablist = makeEl({ tag: 'DIV', attrs: { role: 'tablist' }, children: { '[role="tab"], [role="radio"], button': [weakActiveTab, weakInactiveTab] } });
  const monoStyle = { backgroundColor: 'rgb(255, 255, 255)', color: 'rgb(15, 23, 42)', opacity: '1', fontSize: '12px', fontWeight: '500', fontFamily: '"__JetBrains_Mono_abc123", monospace', textTransform: 'uppercase', letterSpacing: '1.6px' };
  const monoLabels = ['System Overview', 'Data Platform', 'Secure Vault'].map((t, i) =>
    makeEl({ tag: 'SPAN', text: t, rect: { left: 20, top: 200 + i * 24, right: 160, bottom: 218 + i * 24, width: 140, height: 18 }, style: monoStyle })
  );
  const pillStyle = { backgroundColor: 'rgb(244, 244, 245)', color: 'rgb(15, 23, 42)', opacity: '1', fontSize: '12px', borderTopLeftRadius: '999px', borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'rgb(212, 212, 216)', borderBottomWidth: '1px', borderBottomStyle: 'solid', borderBottomColor: 'rgb(212, 212, 216)' };
  const pillKids = ['Zero-DB', 'OIDC SSO', 'AES-256', 'GPU Queue', 'MCP Tools', 'Air-Gapped'].map((t, i) =>
    makeEl({ tag: 'SPAN', text: t, rect: { left: 20 + i * 90, top: 300, right: 100 + i * 90, bottom: 328, width: 80, height: 28 }, style: pillStyle })
  );
  const pillBox = makeEl({ tag: 'DIV', rect: { left: 20, top: 300, right: 600, bottom: 340, width: 580, height: 40 }, domChildren: pillKids });

  const prevWindow = globalThis.window;
  const prevDoc = globalThis.document;
  const prevLoc = globalThis.location;
  const prevGCS = globalThis.getComputedStyle;
  try {
    globalThis.window = { innerWidth: 1440, innerHeight: 900 };
    globalThis.location = { pathname: '/ui/runtime' };
    globalThis.getComputedStyle = (el, pseudo) => (pseudo === '::after' ? el._afterStyle : el._style);
    globalThis.document = {
      documentElement: { scrollWidth: 1440 },
      body: darkHero,
      fonts: [{ family: '"Urbanist"', status: 'unloaded' }, { family: 'Manrope', status: 'error' }],
      querySelector: (sel) => (sel.includes('pagination') ? pagEl : null),
      querySelectorAll: (sel) => {
        if (sel === 'table') return [miniTable];
        if (sel.includes('[role="switch"]')) return [tinyLink, tinySwitch, badContrastBtn];
        if (sel.includes('button:not(:disabled)')) return [tinyLink, badContrastBtn];
        if (sel.startsWith('p, li,')) return [lowContrastSubtitle, fixedCaption];
        if (sel.startsWith('section, article')) return [stuckReveal];
        if (sel === 'svg') return [svgHero];
        if (sel === 'header button, header a, nav button, nav a') return [topBtn];
        if (sel === 'h1, h2, h3, p, button, code') return [lowContrastSubtitle];
        if (sel === '[role="tablist"], [role="radiogroup"]') return [weakTablist];
        if (sel.startsWith('h1, h2, h3, h4, h5, h6')) return monoLabels;
        if (sel === 'div, ul, section, article, aside') return [pillBox];
        return [];
      },
    };
    const res = await runDomAuditInBrowser();
    const ids = new Set(res.issues.map((i) => i.id));
    for (const expected of [
      'mini-table-pagination',
      'undersized-hit-targets',
      'low-contrast-control',
      'low-contrast-text',
      'truncated-topbar-control',
      'unloaded-webfonts',
      'stuck-hidden-reveal',
      'svg-system-font-hero',
      'indistinguishable-active-control',
      'mono-ui-chrome',
      'html-pill-cloud',
    ]) {
      if (!ids.has(expected)) throw new Error(`Self-test failed: missed ${expected} (got ${[...ids].join(', ')})`);
    }
    const hitDetail = res.issues.find((i) => i.id === 'undersized-hit-targets').detail;
    if (!hitDetail.includes('Logs') || !hitDetail.includes('Auto refresh')) {
      throw new Error(`Self-test failed: undersized-hit-targets omitted offending labels (${hitDetail})`);
    }
    if (!DOM_AUDIT_IIFE.startsWith('(') || !DOM_AUDIT_IIFE.endsWith(')()')) {
      throw new Error('Self-test failed: DOM_AUDIT_IIFE wrapper invalid');
    }
    console.log('dom-audit.mjs self-test PASSED (caught pagination, hit-targets+switch, control & AA text contrast, topbar clipping, unloaded webfonts, stuck reveal)');
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDoc;
    globalThis.location = prevLoc;
    globalThis.getComputedStyle = prevGCS;
  }
}

const isCli = process.argv[1] && process.argv[1].endsWith('dom-audit.mjs');
if (isCli) {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) {
    await runSelfTest();
  } else if (args.includes('--print')) {
    console.log(DOM_AUDIT_IIFE);
  } else {
    console.error('Usage: node dom-audit.mjs --print | --self-test');
    process.exit(2);
  }
}
