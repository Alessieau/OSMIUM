(() => {
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const STROKE_PALETTE = ['#1d1d1f', '#ffffff', '#4e93ed', '#0a84ff', '#30d158', '#ff9f0a', '#ff453a', '#bf5af2'];
  const FILL_PALETTE = [
    'transparent',
    '#ffffff',
    'rgba(78, 147, 237, 0.16)',
    'rgba(48, 209, 88, 0.16)',
    'rgba(255, 214, 10, 0.28)',
    'rgba(255, 159, 10, 0.20)',
    'rgba(255, 69, 58, 0.16)',
    'rgba(191, 90, 242, 0.16)'
  ];

  const FONT_PRESETS = {
    sans: 'SF Pro Display, Segoe UI Variable, system-ui, sans-serif',
    serif: 'Georgia, Cambria, Times New Roman, serif',
    mono: 'SF Mono, Cascadia Code, Consolas, monospace',
    hand: 'Segoe Print, Bradley Hand, Comic Sans MS, cursive'
  };

  let host = null;
  let doc = null;
  let readOnly = false;
  let tool = 'select';
  let snapEnabled = false;
  let spaceHeld = false;

  const styleState = {
    stroke: '#1d1d1f',
    fill: 'transparent',
    textColor: '',
    strokeWidth: 2,
    opacity: 1,
    dashed: false,
    rounded: true,
    fontFamily: 'sans',
    fontSize: 15,
    textAlign: 'left',
    bold: false,
    italic: false
  };

  let vp = { x: 0, y: 0, zoom: 1 };
  let selectedIds = new Set();
  let clipboard = [];
  let undoStack = [];
  let redoStack = [];
  let action = null; // { kind: 'pan'|'draw'|'move'|'resize'|'endpoint'|'marquee'|'erase', ... }
  let editingElId = null;
  let editingTableCell = null; // { r, c } when editing a table cell
  let inlineOpenedAt = 0;
  let lastClickInfo = { id: null, time: 0, x: 0, y: 0 };

  const viewEl = () => document.getElementById('view-draw');
  const stageEl = () => document.getElementById('drawStage');
  const svgEl = () => document.getElementById('drawSvg');
  const worldEl = () => document.getElementById('drawWorld');
  const elLayer = () => document.getElementById('drawElementsLayer');
  const selLayer = () => document.getElementById('drawSelectionLayer');
  const prevLayer = () => document.getElementById('drawPreviewLayer');
  const inlineEd = () => document.getElementById('drawInlineEditor');

  function svgNode(tag, attrs = {}) {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) n.setAttribute(k, String(v));
    }
    return n;
  }

  function cloneElements(list) {
    return JSON.parse(JSON.stringify(list || []));
  }

  function pushUndo() {
    if (!doc) return;
    const snap = JSON.stringify(doc.elements || []);
    if (undoStack.length && undoStack[undoStack.length - 1] === snap) return;
    undoStack.push(snap);
    if (undoStack.length > 60) undoStack.shift();
    redoStack = [];
    updateHistoryButtons();
  }

  function updateHistoryButtons() {
    const bu = document.getElementById('btnDrawUndo');
    const br = document.getElementById('btnDrawRedo');
    if (bu) bu.disabled = readOnly || undoStack.length <= 1;
    if (br) br.disabled = readOnly || redoStack.length === 0;
  }

  function undo() {
    if (readOnly || !doc || undoStack.length <= 1) return;
    const cur = undoStack.pop();
    redoStack.push(cur);
    doc.elements = JSON.parse(undoStack[undoStack.length - 1]);
    selectedIds.clear();
    render();
    updateHistoryButtons();
    markDirty();
    host?.playSound('tap');
  }

  function redo() {
    if (readOnly || !doc || !redoStack.length) return;
    const next = redoStack.pop();
    undoStack.push(next);
    doc.elements = JSON.parse(next);
    selectedIds.clear();
    render();
    updateHistoryButtons();
    markDirty();
    host?.playSound('tap');
  }

  function markDirty() {
    if (!doc) return;
    doc.updatedAt = Date.now();
    doc.viewport = { ...vp };
    const pill = document.getElementById('drawSavePill');
    if (pill) pill.textContent = 'Modifications...';
    host?.scheduleSave?.(() => {
      const p2 = document.getElementById('drawSavePill');
      if (p2) p2.textContent = 'Enregistré';
    });
  }

  function nextId() {
    return 'el_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 6);
  }

  function maybeSnap(v) {
    return snapEnabled ? Math.round(v / 20) * 20 : Math.round(v * 10) / 10;
  }

  function clientToWorld(cx, cy) {
    const r = svgEl().getBoundingClientRect();
    return {
      x: (cx - r.left - vp.x) / vp.zoom,
      y: (cy - r.top - vp.y) / vp.zoom
    };
  }

  function getElBBox(el) {
    if (!el) return { x: 0, y: 0, w: 0, h: 0 };
    if (el.type === 'pen' || el.type === 'marker') {
      if (typeof el.x === 'number' && typeof el.w === 'number') return { x: el.x, y: el.y, w: el.w, h: el.h };
      const pts = el.points || [];
      if (!pts.length) return { x: 0, y: 0, w: 0, h: 0 };
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const p of pts) {
        if (p[0] < minX) minX = p[0];
        if (p[1] < minY) minY = p[1];
        if (p[0] > maxX) maxX = p[0];
        if (p[1] > maxY) maxY = p[1];
      }
      return { x: minX, y: minY, w: Math.max(4, maxX - minX), h: Math.max(4, maxY - minY) };
    }
    if (el.type === 'line' || el.type === 'arrow') {
      const x1 = el.x, y1 = el.y, x2 = el.x + el.w, y2 = el.y + el.h;
      return {
        x: Math.min(x1, x2),
        y: Math.min(y1, y2),
        w: Math.max(4, Math.abs(el.w)),
        h: Math.max(4, Math.abs(el.h))
      };
    }
    return {
      x: el.w < 0 ? el.x + el.w : el.x,
      y: el.h < 0 ? el.y + el.h : el.y,
      w: Math.abs(el.w || 0),
      h: Math.abs(el.h || 0)
    };
  }

  function normalizeRect(el) {
    if (el.type === 'line' || el.type === 'arrow' || el.type === 'pen' || el.type === 'marker') return;
    if (el.w < 0) { el.x += el.w; el.w = Math.abs(el.w); }
    if (el.h < 0) { el.y += el.h; el.h = Math.abs(el.h); }
  }

  function buildSmoothPath(points) {
    if (!points || !points.length) return '';
    if (points.length === 1) return `M ${points[0][0]} ${points[0][1]} l 0.1 0`;
    let d = `M ${points[0][0]} ${points[0][1]}`;
    for (let i = 1; i < points.length - 1; i++) {
      const xc = (points[i][0] + points[i + 1][0]) / 2;
      const yc = (points[i][1] + points[i + 1][1]) / 2;
      d += ` Q ${points[i][0]} ${points[i][1]} ${xc} ${yc}`;
    }
    const last = points[points.length - 1];
    d += ` L ${last[0]} ${last[1]}`;
    return d;
  }

  function chaikinSmooth(points, iterations = 2) {
    if (!points || points.length < 3) return points;
    let pts = points.map(p => [p[0], p[1]]);
    for (let it = 0; it < iterations; it++) {
      const next = [pts[0]];
      for (let i = 0; i < pts.length - 1; i++) {
        const [x0, y0] = pts[i], [x1, y1] = pts[i + 1];
        next.push([0.75 * x0 + 0.25 * x1, 0.75 * y0 + 0.25 * y1]);
        next.push([0.25 * x0 + 0.75 * x1, 0.25 * y0 + 0.75 * y1]);
      }
      next.push(pts[pts.length - 1]);
      pts = next;
    }
    return pts.map(([x, y]) => [Math.round(x * 10) / 10, Math.round(y * 10) / 10]);
  }

  function detectQuickShape(rawPts, constrain = false) {
    if (!rawPts || rawPts.length < 5) return null;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let pathLen = 0;
    for (let i = 0; i < rawPts.length; i++) {
      const [px, py] = rawPts[i];
      if (px < minX) minX = px;
      if (py < minY) minY = py;
      if (px > maxX) maxX = px;
      if (py > maxY) maxY = py;
      if (i > 0) pathLen += Math.hypot(px - rawPts[i - 1][0], py - rawPts[i - 1][1]);
    }
    const w = maxX - minX, h = maxY - minY;
    const diag = Math.hypot(w, h);
    if (diag < 18 || pathLen < 18) return null;

    const p0 = rawPts[0], pN = rawPts[rawPts.length - 1];
    const dEnd = Math.hypot(pN[0] - p0[0], pN[1] - p0[1]);

    // 1. Line detection
    let maxPerp = 0;
    for (let i = 1; i < rawPts.length - 1; i++) {
      maxPerp = Math.max(maxPerp, distToSegment(rawPts[i][0], rawPts[i][1], p0[0], p0[1], pN[0], pN[1]));
    }
    if (dEnd >= 24 && maxPerp / dEnd <= 0.12 && dEnd >= pathLen * 0.72) {
      let lx2 = pN[0], ly2 = pN[1];
      if (constrain) {
        const ang = Math.round(Math.atan2(ly2 - p0[1], lx2 - p0[0]) / (Math.PI / 12)) * (Math.PI / 12);
        lx2 = p0[0] + dEnd * Math.cos(ang);
        ly2 = p0[1] + dEnd * Math.sin(ang);
      }
      return {
        type: 'line', label: 'Ligne',
        x: p0[0], y: p0[1], w: lx2 - p0[0], h: ly2 - p0[1],
        cx: p0[0], cy: p0[1], isCircle: false
      };
    }

    // 2. Closed or nearly closed loop -> Circle / Ellipse / Rectangle / Diamond
    const isClosed = dEnd <= Math.max(42, diag * 0.42) || pathLen >= diag * 2.1;
    if (isClosed && w >= 14 && h >= 14) {
      const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
      const rx = w / 2, ry = h / 2;
      let ellSum = 0, rectSum = 0, diaSum = 0;
      for (const [px, py] of rawPts) {
        const nx = (px - cx) / rx;
        const ny = (py - cy) / ry;
        const eEll = Math.hypot(nx, ny) - 1;
        const eRect = Math.max(Math.abs(nx), Math.abs(ny)) - 1;
        const eDia = (Math.abs(nx) + Math.abs(ny)) - 1;
        ellSum += eEll * eEll;
        rectSum += eRect * eRect;
        diaSum += eDia * eDia;
      }
      const ellErr = Math.sqrt(ellSum / rawPts.length);
      const rectErr = Math.sqrt(rectSum / rawPts.length);
      const diaErr = Math.sqrt(diaSum / rawPts.length);
      const nearSquare = Math.abs(w - h) / Math.max(w, h) <= 0.24;

      if (ellErr <= rectErr * 1.15 && ellErr <= diaErr && ellErr <= 0.34) {
        const isCircle = constrain || nearSquare;
        const cw = isCircle ? (w + h) / 2 : w;
        const ch = isCircle ? cw : h;
        return {
          type: 'ellipse', label: isCircle ? 'Cercle' : 'Ellipse',
          x: cx - cw / 2, y: cy - ch / 2, w: cw, h: ch,
          cx, cy, isCircle
        };
      }
      if (diaErr < rectErr * 0.92 && diaErr <= 0.32) {
        const sw = constrain ? (w + h) / 2 : w;
        const sh = constrain ? sw : h;
        return {
          type: 'diamond', label: 'Losange',
          x: cx - sw / 2, y: cy - sh / 2, w: sw, h: sh,
          cx, cy, isCircle: constrain
        };
      }
      if (rectErr <= 0.36) {
        const isSquare = constrain || nearSquare;
        const rw = isSquare ? (w + h) / 2 : w;
        const rh = isSquare ? rw : h;
        return {
          type: 'rect', label: isSquare ? 'Carré' : 'Rectangle',
          x: cx - rw / 2, y: cy - rh / 2, w: rw, h: rh,
          cx, cy, isCircle: isSquare
        };
      }
    }
    return null;
  }

  function showModePill(text) {
    const pill = document.getElementById('drawModePill');
    if (!pill) return;
    if (text) {
      pill.textContent = text;
      pill.classList.add('show');
    } else {
      pill.classList.remove('show');
    }
  }

  function isDarkBoardBg(bg = doc?.boardBg) {
    return bg === 'dark' || bg === 'blueprint';
  }

  function resolveFontCss(el) {
    const key = el?.fontFamily || 'sans';
    return FONT_PRESETS[key] || key || FONT_PRESETS.sans;
  }

  function resolveInkColor(el, isSticky = false) {
    if (el?.textColor) return el.textColor;
    if (isSticky) return '#1d1d1f';
    const s = el?.stroke || (isDarkBoardBg() ? '#f5f5f7' : '#1d1d1f');
    if (!isDarkBoardBg() && (s.toLowerCase() === '#ffffff' || s.toLowerCase() === '#f5f5f7')) return '#1d1d1f';
    if (isDarkBoardBg() && (s.toLowerCase() === '#1d1d1f' || s.toLowerCase() === '#000000')) return '#f5f5f7';
    return s;
  }

  function createElementSvg(el, isExport = false) {
    const g = svgNode('g', { 'data-id': el.id });
    if (typeof el.opacity === 'number' && el.opacity < 1) {
      g.setAttribute('opacity', String(Math.max(0.05, Math.min(1, el.opacity))));
    }
    const sw = el.strokeWidth || 2;
    const stroke = el.stroke || (isDarkBoardBg() ? '#f5f5f7' : '#1d1d1f');
    const fill = el.fill && el.fill !== 'transparent' ? el.fill : 'none';
    const dash = el.dashed ? `${sw * 2.5} ${sw * 2}` : null;

    if (el.type === 'pen' || el.type === 'marker') {
      const isMarker = el.type === 'marker';
      const p = svgNode('path', {
        d: buildSmoothPath(el.points),
        fill: 'none',
        stroke,
        'stroke-width': isMarker ? Math.max(12, sw * 3.5) : sw,
        'stroke-linecap': 'round',
        'stroke-linejoin': 'round',
        opacity: isMarker ? 0.36 : 1,
        'stroke-dasharray': dash
      });
      g.appendChild(p);
      return g;
    }

    if (el.type === 'line' || el.type === 'arrow') {
      const x1 = el.x, y1 = el.y, x2 = el.x + el.w, y2 = el.y + el.h;
      const l = svgNode('line', {
        x1, y1, x2, y2, stroke, 'stroke-width': sw, 'stroke-linecap': 'round',
        'stroke-dasharray': dash
      });
      g.appendChild(l);
      if (el.type === 'arrow') {
        const ang = Math.atan2(y2 - y1, x2 - x1);
        const headLen = Math.max(10, sw * 4.2);
        const a1 = ang - Math.PI / 6.5;
        const a2 = ang + Math.PI / 6.5;
        const px1 = (x2 - headLen * Math.cos(a1)).toFixed(2);
        const py1 = (y2 - headLen * Math.sin(a1)).toFixed(2);
        const px2 = (x2 - headLen * Math.cos(a2)).toFixed(2);
        const py2 = (y2 - headLen * Math.sin(a2)).toFixed(2);
        g.appendChild(svgNode('polygon', {
          points: `${x2},${y2} ${px1},${py1} ${px2},${py2}`,
          fill: stroke
        }));
      }
      if (el.text) appendWrappedTextSvg(g, el.text, (x1 + x2) / 2, (y1 + y2) / 2 - 10, 180, el.fontSize || 13, resolveInkColor(el), 'middle', el);
      return g;
    }

    const bb = getElBBox(el);
    if (el.type === 'rect' || el.type === 'sticky') {
      const isSticky = el.type === 'sticky';
      const rx = isSticky ? 12 : (el.rounded !== false ? Math.min(12, bb.w / 4, bb.h / 4) : 0);
      const rectFill = isSticky ? (el.fill && el.fill !== 'transparent' ? el.fill : '#fef08a') : fill;
      const rectStroke = isSticky ? 'rgba(0,0,0,0.12)' : stroke;
      const r = svgNode('rect', {
        x: bb.x, y: bb.y, width: bb.w, height: bb.h, rx, ry: rx,
        fill: rectFill, stroke: rectStroke, 'stroke-width': isSticky ? 1 : sw,
        'stroke-dasharray': isSticky ? null : dash,
        filter: isSticky && !isExport ? 'drop-shadow(0 8px 18px rgba(0,0,0,0.14))' : null
      });
      g.appendChild(r);
      if (el.text) {
        const anchor = el.textAlign === 'start' || el.textAlign === 'left' ? 'start' : el.textAlign === 'end' || el.textAlign === 'right' ? 'end' : (isSticky ? 'start' : 'middle');
        appendCenteredBoxText(g, el.text, bb, el.fontSize || 14, resolveInkColor(el, isSticky), anchor, el);
      }
      return g;
    }

    if (el.type === 'ellipse') {
      const e = svgNode('ellipse', {
        cx: bb.x + bb.w / 2, cy: bb.y + bb.h / 2, rx: bb.w / 2, ry: bb.h / 2,
        fill, stroke, 'stroke-width': sw, 'stroke-dasharray': dash
      });
      g.appendChild(e);
      if (el.text) {
        const anchor = el.textAlign === 'left' ? 'start' : el.textAlign === 'right' ? 'end' : 'middle';
        appendCenteredBoxText(g, el.text, bb, el.fontSize || 14, resolveInkColor(el), anchor, el);
      }
      return g;
    }

    if (el.type === 'diamond') {
      const cx = bb.x + bb.w / 2, cy = bb.y + bb.h / 2;
      const d = svgNode('polygon', {
        points: `${cx},${bb.y} ${bb.x + bb.w},${cy} ${cx},${bb.y + bb.h} ${bb.x},${cy}`,
        fill, stroke, 'stroke-width': sw, 'stroke-linejoin': 'round', 'stroke-dasharray': dash
      });
      g.appendChild(d);
      if (el.text) {
        const anchor = el.textAlign === 'left' ? 'start' : el.textAlign === 'right' ? 'end' : 'middle';
        appendCenteredBoxText(g, el.text, bb, el.fontSize || 13.5, resolveInkColor(el), anchor, el);
      }
      return g;
    }

    if (el.type === 'table') {
      const rows = Math.max(1, el.rows || 3);
      const cols = Math.max(1, el.cols || 3);
      const cells = Array.isArray(el.cells) ? el.cells : [];
      const cw = bb.w / cols;
      const rh = bb.h / rows;
      const dark = isDarkBoardBg();
      const borderClr = el.stroke || (dark ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.16)');
      const headBg = el.fill && el.fill !== 'transparent' ? el.fill : (dark ? 'rgba(76,139,255,0.18)' : 'rgba(47,107,255,0.09)');
      const bodyBg = dark ? 'rgba(28,28,32,0.85)' : 'rgba(255,255,255,0.92)';
      const rx = el.rounded !== false ? 8 : 0;
      const fs = el.fontSize || 13;

      g.appendChild(svgNode('rect', { x: bb.x, y: bb.y, width: bb.w, height: bb.h, rx, ry: rx, fill: bodyBg, stroke: borderClr, 'stroke-width': sw }));
      if (rows >= 1) {
        g.appendChild(svgNode('rect', { x: bb.x, y: bb.y, width: bb.w, height: rh, rx, ry: rx, fill: headBg }));
        if (rows > 1 && rx > 0) g.appendChild(svgNode('rect', { x: bb.x, y: bb.y + rh / 2, width: bb.w, height: rh / 2, fill: headBg }));
      }
      for (let r = 1; r < rows; r++) {
        g.appendChild(svgNode('line', { x1: bb.x, y1: bb.y + r * rh, x2: bb.x + bb.w, y2: bb.y + r * rh, stroke: borderClr, 'stroke-width': 1 }));
      }
      for (let c = 1; c < cols; c++) {
        g.appendChild(svgNode('line', { x1: bb.x + c * cw, y1: bb.y, x2: bb.x + c * cw, y2: bb.y + bb.h, stroke: borderClr, 'stroke-width': 1 }));
      }
      const ink = resolveInkColor(el);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (editingElId === el.id && editingTableCell && editingTableCell.r === r && editingTableCell.c === c) continue;
          const val = (cells[r] && cells[r][c]) ? String(cells[r][c]) : '';
          if (!val) continue;
          const cellBox = { x: bb.x + c * cw, y: bb.y + r * rh, w: cw, h: rh };
          const cellEl = { ...el, bold: r === 0 ? true : el.bold };
          appendCenteredBoxText(g, val, cellBox, fs, ink, 'middle', cellEl);
        }
      }
      return g;
    }

    if (el.type === 'text') {
      const fs = el.fontSize || 15;
      const anchor = el.textAlign === 'center' ? 'middle' : el.textAlign === 'right' ? 'end' : 'start';
      const tx = anchor === 'middle' ? bb.x + bb.w / 2 : anchor === 'end' ? bb.x + bb.w : bb.x;
      appendWrappedTextSvg(g, el.text || '', tx, bb.y + fs, Math.max(bb.w, 60), fs, resolveInkColor(el), anchor, el);
      return g;
    }

    if (el.type === 'image') {
      const img = svgNode('image', {
        x: bb.x, y: bb.y, width: bb.w, height: bb.h,
        href: el.src || '', preserveAspectRatio: 'xMidYMid meet'
      });
      g.appendChild(img);
      g.appendChild(svgNode('rect', {
        x: bb.x, y: bb.y, width: bb.w, height: bb.h, rx: 8,
        fill: 'none', stroke: 'rgba(128,128,140,0.22)', 'stroke-width': 1
      }));
      return g;
    }

    return g;
  }

  function wrapLines(text, maxW, fontSize) {
    const approxCharW = fontSize * 0.56;
    const maxChars = Math.max(6, Math.floor((maxW - 14) / approxCharW));
    const lines = [];
    String(text || '').split(/\r?\n/).forEach(para => {
      if (!para) { lines.push(''); return; }
      const words = para.split(' ');
      let cur = '';
      words.forEach(w => {
        if ((cur ? cur.length + 1 : 0) + w.length <= maxChars) {
          cur = cur ? `${cur} ${w}` : w;
        } else {
          if (cur) lines.push(cur);
          while (w.length > maxChars) { lines.push(w.slice(0, maxChars)); w = w.slice(maxChars); }
          cur = w;
        }
      });
      lines.push(cur);
    });
    return lines;
  }

  function appendWrappedTextSvg(g, text, x, y, maxW, fontSize, color, anchor = 'start', el = null) {
    const lines = wrapLines(text, maxW, fontSize);
    const t = svgNode('text', {
      x, y, fill: color, 'font-size': fontSize,
      'font-family': resolveFontCss(el),
      'font-weight': el?.bold ? '700' : '500',
      'font-style': el?.italic ? 'italic' : 'normal',
      'text-anchor': anchor
    });
    lines.forEach((line, i) => {
      const ts = svgNode('tspan', { x, dy: i === 0 ? 0 : fontSize * 1.32 });
      ts.textContent = line || ' ';
      t.appendChild(ts);
    });
    g.appendChild(t);
  }

  function appendCenteredBoxText(g, text, bb, fontSize, color, anchor = 'middle', el = null) {
    const lines = wrapLines(text, Math.max(60, bb.w), fontSize);
    const totalH = lines.length * fontSize * 1.32;
    const startY = anchor === 'start'
      ? bb.y + 14 + fontSize
      : bb.y + Math.max(fontSize + 8, (bb.h - totalH) / 2 + fontSize * 0.85);
    const tx = anchor === 'middle' ? bb.x + bb.w / 2 : anchor === 'end' ? bb.x + bb.w - 12 : bb.x + 12;
    const t = svgNode('text', {
      x: tx, y: startY, fill: color, 'font-size': fontSize,
      'font-family': resolveFontCss(el),
      'font-weight': el?.bold ? '700' : '500',
      'font-style': el?.italic ? 'italic' : 'normal',
      'text-anchor': anchor
    });
    lines.forEach((line, i) => {
      const ts = svgNode('tspan', { x: tx, dy: i === 0 ? 0 : fontSize * 1.32 });
      ts.textContent = line || ' ';
      t.appendChild(ts);
    });
    g.appendChild(t);
  }

  function applyWorldTransform() {
    const w = worldEl();
    if (w) w.setAttribute('transform', `translate(${vp.x} ${vp.y}) scale(${vp.zoom})`);
    const zr = document.getElementById('btnDrawZoomReset');
    if (zr) zr.textContent = `${Math.round(vp.zoom * 100)}%`;
    positionFloatingBubble();
  }

  function applyStageBg() {
    const st = stageEl();
    if (!st || !doc) return;
    const bg = doc.boardBg || 'dots';
    st.classList.remove('bg-dots', 'bg-grid', 'bg-white', 'bg-dark', 'bg-transparent', 'bg-blueprint', 'bg-blueprint-light');
    st.classList.add(`bg-${bg}`);
    const sel = document.getElementById('drawBgSelect');
    if (sel) sel.value = bg;
    const dark = isDarkBoardBg(bg);
    if (dark && styleState.stroke === '#1d1d1f') setStrokeColor('#f5f5f7', false);
    else if (!dark && styleState.stroke === '#f5f5f7') setStrokeColor('#1d1d1f', false);
  }

  function positionFloatingBubble() {
    const bubble = document.getElementById('drawFloatingBubble');
    const st = stageEl();
    if (!bubble || !st || !doc) return;
    const selEls = getSelectedElements();
    if (!selEls.length || editingElId) {
      bubble.classList.remove('show');
      return;
    }
    const box = getCombinedBBox(selEls);
    const sx = vp.x + (box.x + box.w / 2) * vp.zoom;
    const syTop = vp.y + box.y * vp.zoom;
    const syBot = vp.y + (box.y + box.h) * vp.zoom;
    const stW = st.clientWidth || 900;
    const stH = st.clientHeight || 600;
    const bw = bubble.offsetWidth || 360;
    const bh = bubble.offsetHeight || 42;

    const left = Math.max(14, Math.min(stW - bw - 14, sx - bw / 2));
    let top = syTop - bh - 14;
    if (top < 12) top = Math.min(stH - bh - 64, syBot + 14);
    bubble.style.left = `${Math.round(left)}px`;
    bubble.style.top = `${Math.round(top)}px`;
    bubble.classList.add('show');

    const ref = selEls[0];
    const hasTextCap = ['text', 'sticky', 'rect', 'ellipse', 'diamond', 'arrow', 'line', 'table'].includes(ref.type);
    const isImg = ref.type === 'image';
    const isTable = ref.type === 'table';
    bubble.querySelectorAll('[data-bubble-grp="text"]').forEach(n => { n.style.display = hasTextCap ? 'inline-flex' : 'none'; });
    bubble.querySelectorAll('[data-bubble-grp="fill"]').forEach(n => { n.style.display = !isImg ? 'inline-flex' : 'none'; });
    bubble.querySelectorAll('[data-bubble-grp="shape"]').forEach(n => { n.style.display = !isImg ? 'inline-flex' : 'none'; });
    bubble.querySelectorAll('[data-bubble-grp="table"]').forEach(n => { n.style.display = isTable ? 'inline-flex' : 'none'; });
  }

  function render() {
    const elL = elLayer();
    const selL = selLayer();
    if (!elL || !selL || !doc) return;
    applyWorldTransform();

    elL.innerHTML = '';
    (doc.elements || []).forEach(el => {
      if (el.id === editingElId && !editingTableCell) return;
      elL.appendChild(createElementSvg(el, false));
    });

    selL.innerHTML = '';
    const selEls = getSelectedElements();
    const insp = document.getElementById('drawInspector');
    if (insp) {
      const showBrushOnly = (tool === 'pen' || tool === 'marker' || tool === 'eraser') && selEls.length === 0;
      insp.classList.toggle('show-brush', showBrushOnly);
    }
    const sa = document.getElementById('drawSelActions');
    if (sa) sa.style.display = selEls.length ? 'flex' : 'none';
    syncTextInspectorUi();

    if (selEls.length === 1 && (selEls[0].type === 'line' || selEls[0].type === 'arrow')) {
      const e = selEls[0];
      selL.appendChild(svgNode('line', {
        x1: e.x, y1: e.y, x2: e.x + e.w, y2: e.y + e.h,
        stroke: '#4e93ed', 'stroke-width': 1.5 / vp.zoom, 'stroke-dasharray': `${4 / vp.zoom} ${3 / vp.zoom}`
      }));
      [['start', e.x, e.y], ['end', e.x + e.w, e.y + e.h]].forEach(([h, hx, hy]) => {
        selL.appendChild(svgNode('circle', {
          cx: hx, cy: hy, r: 5.5 / vp.zoom,
          fill: '#ffffff', stroke: '#4e93ed', 'stroke-width': 2 / vp.zoom,
          'data-endpoint': h, style: 'cursor:pointer'
        }));
      });
    } else if (selEls.length >= 1) {
      const box = getCombinedBBox(selEls);
      const pad = 4 / vp.zoom;
      const rx = box.x - pad, ry = box.y - pad, rw = box.w + pad * 2, rh = box.h + pad * 2;
      selL.appendChild(svgNode('rect', {
        x: rx, y: ry, width: rw, height: rh,
        fill: 'none', stroke: '#4e93ed', 'stroke-width': 1.5 / vp.zoom,
        rx: 4 / vp.zoom
      }));
      const handles = [
        ['nw', rx, ry, 'nwse-resize'],
        ['n', rx + rw / 2, ry, 'ns-resize'],
        ['ne', rx + rw, ry, 'nesw-resize'],
        ['e', rx + rw, ry + rh / 2, 'ew-resize'],
        ['se', rx + rw, ry + rh, 'nwse-resize'],
        ['s', rx + rw / 2, ry + rh, 'ns-resize'],
        ['sw', rx, ry + rh, 'nesw-resize'],
        ['w', rx, ry + rh / 2, 'ew-resize']
      ];
      handles.forEach(([pos, hx, hy, cur]) => {
        selL.appendChild(svgNode('circle', {
          cx: hx, cy: hy, r: 5 / vp.zoom,
          fill: '#ffffff', stroke: '#4e93ed', 'stroke-width': 1.8 / vp.zoom,
          'data-handle': pos, style: `cursor:${cur}`
        }));
      });
    }
    positionFloatingBubble();
  }

  function renderPreview(el) {
    const pL = prevLayer();
    if (!pL) return;
    pL.innerHTML = '';
    if (el) pL.appendChild(createElementSvg(el, false));
  }

  function getSelectedElements() {
    if (!doc) return [];
    return (doc.elements || []).filter(e => selectedIds.has(e.id));
  }

  function getCombinedBBox(list) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    list.forEach(e => {
      const b = getElBBox(e);
      if (b.x < minX) minX = b.x;
      if (b.y < minY) minY = b.y;
      if (b.x + b.w > maxX) maxX = b.x + b.w;
      if (b.y + b.h > maxY) maxY = b.y + b.h;
    });
    return { x: minX, y: minY, w: Math.max(4, maxX - minX), h: Math.max(4, maxY - minY) };
  }

  function distToSegment(px, py, x1, y1, x2, y2) {
    const dx = x2 - x1, dy = y2 - y1;
    const lenSq = dx * dx + dy * dy;
    if (lenSq === 0) return Math.hypot(px - x1, py - y1);
    const t = Math.max(0, Math.min(1, ((px - x1) * dx + (py - y1) * dy) / lenSq));
    return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
  }

  function hitTestElement(wx, wy, forEdit = false) {
    if (!doc || !doc.elements) return null;
    const tol = Math.max(8 / vp.zoom, 6);
    for (let i = doc.elements.length - 1; i >= 0; i--) {
      const el = doc.elements[i];
      if (el.type === 'pen' || el.type === 'marker') {
        const b = getElBBox(el);
        if (wx < b.x - tol || wx > b.x + b.w + tol || wy < b.y - tol || wy > b.y + b.h + tol) continue;
        const pts = el.points || [];
        for (let k = 0; k < pts.length - 1; k++) {
          if (distToSegment(wx, wy, pts[k][0], pts[k][1], pts[k + 1][0], pts[k + 1][1]) <= tol + (el.strokeWidth || 2)) return el;
        }
        if (pts.length === 1 && Math.hypot(wx - pts[0][0], wy - pts[0][1]) <= tol) return el;
      } else if (el.type === 'line' || el.type === 'arrow') {
        if (distToSegment(wx, wy, el.x, el.y, el.x + el.w, el.y + el.h) <= tol + (el.strokeWidth || 2)) return el;
      } else {
        const b = getElBBox(el);
        let effH = b.h;
        if (el.type === 'text' && el.text) {
          const fs = el.fontSize || 15;
          effH = Math.max(b.h, wrapLines(el.text, Math.max(b.w, 60), fs).length * fs * 1.4 + 10);
        }
        const inside = wx >= b.x - tol && wx <= b.x + b.w + tol && wy >= b.y - tol && wy <= b.y + effH + tol;
        if (!inside) continue;
        const isLargeEmptyContainer = !forEdit && (b.w >= 260 && b.h >= 200)
          && (el.type === 'rect' || el.type === 'ellipse' || el.type === 'diamond')
          && (!el.fill || el.fill === 'transparent') && !el.text && !selectedIds.has(el.id);
        if (isLargeEmptyContainer) {
          const nearBorder = Math.abs(wx - b.x) <= tol || Math.abs(wx - (b.x + b.w)) <= tol
            || Math.abs(wy - b.y) <= tol || Math.abs(wy - (b.y + b.h)) <= tol;
          if (!nearBorder) continue;
        }
        return el;
      }
    }
    return null;
  }

  function setTool(nextTool) {
    tool = nextTool;
    const st = stageEl();
    if (st) {
      [...st.classList].forEach(c => { if (c.startsWith('tool-')) st.classList.remove(c); });
      st.classList.add(`tool-${tool}`);
    }
    document.querySelectorAll('#drawToolDock [data-draw-tool]').forEach(b => {
      b.classList.toggle('active', b.dataset.drawTool === tool);
    });
    const insp = document.getElementById('drawInspector');
    if (insp) {
      const showBrushOnly = (tool === 'pen' || tool === 'marker' || tool === 'eraser') && selectedIds.size === 0;
      insp.classList.toggle('show-brush', showBrushOnly);
    }
    requestAnimationFrame(() => window.OsmiumLiquid?.syncAllPills?.());
  }

  function buildSwatches() {
    const sRow = document.getElementById('drawStrokeSwatches');
    const fRow = document.getElementById('drawFillSwatches');
    if (sRow) {
      sRow.innerHTML = '';
      STROKE_PALETTE.forEach(col => {
        const b = document.createElement('button');
        b.className = 'draw-swatch tactile' + (styleState.stroke === col ? ' active' : '');
        b.style.background = col;
        b.addEventListener('click', () => setStrokeColor(col, true));
        sRow.appendChild(b);
      });
    }
    if (fRow) {
      fRow.innerHTML = '';
      FILL_PALETTE.forEach(col => {
        const b = document.createElement('button');
        b.className = 'draw-swatch tactile' + (styleState.fill === col ? ' active' : '');
        b.style.background = col === 'transparent' ? 'linear-gradient(135deg,#242428 45%,#f87171 50%,#242428 55%)' : col;
        b.title = col === 'transparent' ? 'Aucun remplissage' : col;
        b.addEventListener('click', () => setFillColor(col, true));
        fRow.appendChild(b);
      });
    }
  }

  function setStrokeColor(col, applyToSel = true) {
    styleState.stroke = col;
    const ci = document.getElementById('drawStrokeCustom');
    if (ci && /^#[0-9a-f]{6}$/i.test(col)) ci.value = col;
    buildSwatches();
    if (applyToSel && selectedIds.size && !readOnly) {
      getSelectedElements().forEach(e => { e.stroke = col; });
      pushUndo();
      render();
      markDirty();
    }
  }

  function setFillColor(col, applyToSel = true) {
    styleState.fill = col;
    buildSwatches();
    if (applyToSel && selectedIds.size && !readOnly) {
      getSelectedElements().forEach(e => { e.fill = col; });
      pushUndo();
      render();
      markDirty();
    }
  }

  function applyScaleToElement(el, origBox, newBox) {
    const sx = newBox.w / Math.max(origBox.w, 1);
    const sy = newBox.h / Math.max(origBox.h, 1);
    if (el.type === 'pen' || el.type === 'marker') {
      el.points = el._origPoints.map(([px, py]) => [
        newBox.x + (px - el._origBox.x) * sx,
        newBox.y + (py - el._origBox.y) * sy
      ]);
      delete el.x; delete el.y; delete el.w; delete el.h;
    } else if (el.type === 'line' || el.type === 'arrow') {
      el.x = newBox.x + (el._origBox.x - origBox.x) * sx;
      el.y = newBox.y + (el._origBox.y - origBox.y) * sy;
      el.w = el._origDelta.w * sx;
      el.h = el._origDelta.h * sy;
    } else {
      el.x = newBox.x + (el._origBox.x - origBox.x) * sx;
      el.y = newBox.y + (el._origBox.y - origBox.y) * sy;
      el.w = Math.max(12, el._origBox.w * sx);
      el.h = Math.max(12, el._origBox.h * sy);
    }
  }

  function syncTextInspectorUi() {
    const selEls = getSelectedElements();
    const editingEl = editingElId && doc ? doc.elements.find(x => x.id === editingElId) : null;
    const ref = editingEl || selEls[0];
    const fs = ref?.fontSize || styleState.fontSize || 15;
    const isBold = ref ? !!ref.bold : !!styleState.bold;
    const isItalic = ref ? !!ref.italic : !!styleState.italic;
    const ff = ref?.fontFamily || styleState.fontFamily || 'sans';
    const tc = ref?.textColor || resolveInkColor(ref || {}, ref?.type === 'sticky');
    const op = typeof ref?.opacity === 'number' ? ref.opacity : styleState.opacity;

    const lbl = document.getElementById('drawFontSizeVal');
    if (lbl) lbl.textContent = `${fs}px`;
    const bLbl = document.getElementById('dbFontSizeVal');
    if (bLbl) bLbl.textContent = `${fs}`;
    document.getElementById('btnDrawBold')?.classList.toggle('active', isBold);
    document.getElementById('btnDrawItalic')?.classList.toggle('active', isItalic);
    document.getElementById('dbBold')?.classList.toggle('active', isBold);
    document.getElementById('dbItalic')?.classList.toggle('active', isItalic);

    const fSel = document.getElementById('drawFontSelect');
    if (fSel) fSel.value = ff;
    const bfSel = document.getElementById('dbFontSelect');
    if (bfSel) bfSel.value = ff;
    const tcInp = document.getElementById('drawTextColorCustom');
    if (tcInp && /^#[0-9a-f]{6}$/i.test(tc)) tcInp.value = tc;
    const btcInp = document.getElementById('dbTextColor');
    if (btcInp && /^#[0-9a-f]{6}$/i.test(tc)) btcInp.value = tc;
    const bStroke = document.getElementById('dbStrokeColor');
    if (bStroke && /^#[0-9a-f]{6}$/i.test(ref?.stroke || styleState.stroke)) bStroke.value = ref?.stroke || styleState.stroke;
    const bFill = document.getElementById('dbFillColor');
    if (bFill && /^#[0-9a-f]{6}$/i.test(ref?.fill || '')) bFill.value = ref.fill;
    const opInp = document.getElementById('dbOpacity');
    if (opInp) opInp.value = String(Math.round((op ?? 1) * 100));
  }

  function applyTextFormatting({ deltaSize = 0, toggleBold = false, toggleItalic = false, fontFamily = null, textColor = null, textAlign = null }) {
    if (readOnly) return;
    const editingEl = editingElId && doc ? doc.elements.find(x => x.id === editingElId) : null;
    const targets = editingEl ? [editingEl] : getSelectedElements();
    const baseFs = targets[0]?.fontSize || styleState.fontSize || 15;
    const nextFs = deltaSize ? Math.min(72, Math.max(10, baseFs + deltaSize)) : baseFs;
    const nextBold = toggleBold ? !(targets[0] ? !!targets[0].bold : styleState.bold) : (targets[0] ? !!targets[0].bold : styleState.bold);
    const nextItalic = toggleItalic ? !(targets[0] ? !!targets[0].italic : styleState.italic) : (targets[0] ? !!targets[0].italic : styleState.italic);

    if (deltaSize) styleState.fontSize = nextFs;
    if (toggleBold) styleState.bold = nextBold;
    if (toggleItalic) styleState.italic = nextItalic;
    if (fontFamily) styleState.fontFamily = fontFamily;
    if (textColor !== null) styleState.textColor = textColor;
    if (textAlign) styleState.textAlign = textAlign;

    if (targets.length) {
      targets.forEach(el => {
        if (deltaSize) {
          el.fontSize = Math.min(72, Math.max(10, (el.fontSize || 15) + deltaSize));
          if (el.type === 'text' && el.text) {
            const lines = el.text.split(/\r?\n/);
            const maxLen = Math.max(...lines.map(l => l.length), 4);
            el.w = Math.max(el.w || 120, Math.min(540, maxLen * el.fontSize * 0.62 + 16));
            el.h = Math.max(30, lines.length * el.fontSize * 1.4);
          }
        }
        if (toggleBold) el.bold = nextBold;
        if (toggleItalic) el.italic = nextItalic;
        if (fontFamily) el.fontFamily = fontFamily;
        if (textColor !== null) el.textColor = textColor;
        if (textAlign) el.textAlign = textAlign;
      });
      const ed = inlineEd();
      if (editingEl && ed) {
        ed.style.fontSize = `${(editingEl.fontSize || 15) * vp.zoom}px`;
        ed.style.fontWeight = editingEl.bold ? '700' : '500';
        ed.style.fontStyle = editingEl.italic ? 'italic' : 'normal';
        ed.style.fontFamily = resolveFontCss(editingEl);
        ed.style.color = resolveInkColor(editingEl, editingEl.type === 'sticky');
        if (textAlign) ed.style.textAlign = textAlign;
      } else {
        pushUndo();
      }
      render();
      markDirty();
    }
    syncTextInspectorUi();
  }

  function openInlineTextEditor(el, initialEmpty = false, tableCell = null) {
    if (readOnly) return;
    const ed = inlineEd();
    if (!ed) return;
    editingElId = el.id;
    editingTableCell = tableCell;
    inlineOpenedAt = Date.now();
    const bb = getElBBox(el);
    let tx = bb.x, ty = bb.y, w = Math.max(150, bb.w || 180), h = Math.max(42, bb.h || 42);
    let curVal = initialEmpty ? '' : (el.text || '');

    if (el.type === 'table' && tableCell) {
      const rows = Math.max(1, el.rows || 3);
      const cols = Math.max(1, el.cols || 3);
      const cw = bb.w / cols;
      const rh = bb.h / rows;
      tx = bb.x + tableCell.c * cw;
      ty = bb.y + tableCell.r * rh;
      w = Math.max(70, cw);
      h = Math.max(30, rh);
      curVal = initialEmpty ? '' : ((el.cells?.[tableCell.r]?.[tableCell.c]) || '');
    }

    const fs = el.fontSize || (el.type === 'text' ? styleState.fontSize : 13.5);
    const isDarkBoard = isDarkBoardBg();
    ed.value = curVal;
    ed.placeholder = el.type === 'text' ? 'Écrire un texte...' : 'Texte...';
    ed.style.display = 'block';
    ed.style.left = `${vp.x + tx * vp.zoom}px`;
    ed.style.top = `${vp.y + ty * vp.zoom}px`;
    ed.style.width = `${w * vp.zoom}px`;
    ed.style.minHeight = `${h * vp.zoom}px`;
    ed.style.fontSize = `${fs * vp.zoom}px`;
    ed.style.fontFamily = resolveFontCss(el);
    ed.style.fontWeight = (el.bold || (el.type === 'table' && tableCell?.r === 0)) ? '700' : '500';
    ed.style.fontStyle = el.italic ? 'italic' : 'normal';
    ed.style.background = isDarkBoard ? 'rgba(18, 22, 34, 0.96)' : 'rgba(255, 255, 255, 0.98)';
    ed.style.color = resolveInkColor(el, el.type === 'sticky');
    ed.style.textAlign = el.textAlign || ((el.type === 'rect' || el.type === 'ellipse' || el.type === 'diamond' || el.type === 'table') ? 'center' : 'left');
    render();
    ed.focus();
    ed.select();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => { if (editingElId === el.id) ed.focus(); });
    }
    syncTextInspectorUi();
  }

  function commitInlineTextEditor(fromBlur = false) {
    const ed = inlineEd();
    if (!ed || !editingElId || !doc) return;
    if (fromBlur === true && (Date.now() - inlineOpenedAt) < 180) {
      ed.focus();
      return;
    }
    const el = doc.elements.find(x => x.id === editingElId);
    const val = ed.value;
    const tCell = editingTableCell;
    editingElId = null;
    editingTableCell = null;
    ed.style.display = 'none';
    if (el) {
      if (el.type === 'table' && tCell) {
        if (!Array.isArray(el.cells)) el.cells = Array.from({ length: el.rows || 3 }, () => Array(el.cols || 3).fill(''));
        if (!Array.isArray(el.cells[tCell.r])) el.cells[tCell.r] = Array(el.cols || 3).fill('');
        el.cells[tCell.r][tCell.c] = val;
      } else if (el.type === 'text' && !val.trim()) {
        doc.elements = doc.elements.filter(x => x.id !== el.id);
        selectedIds.delete(el.id);
      } else {
        el.text = val;
        if (el.type === 'text') {
          const lines = val.split(/\r?\n/);
          const maxLen = Math.max(...lines.map(l => l.length), 4);
          el.w = Math.max(90, Math.min(540, maxLen * (el.fontSize || 15) * 0.62 + 18));
          el.h = Math.max(32, lines.length * (el.fontSize || 15) * 1.4);
        }
      }
      pushUndo();
      render();
      markDirty();
    }
  }

  function deleteSelected() {
    if (readOnly || !doc || !selectedIds.size) return;
    doc.elements = doc.elements.filter(e => !selectedIds.has(e.id));
    selectedIds.clear();
    pushUndo();
    render();
    markDirty();
    host?.playSound('tap');
  }

  function duplicateSelected() {
    if (readOnly || !doc || !selectedIds.size) return;
    const clones = cloneElements(getSelectedElements()).map(c => {
      c.id = nextId();
      if (c.points) c.points = c.points.map(([x, y]) => [x + 24, y + 24]);
      if (typeof c.x === 'number') { c.x += 24; c.y += 24; }
      return c;
    });
    doc.elements.push(...clones);
    selectedIds = new Set(clones.map(c => c.id));
    pushUndo();
    render();
    markDirty();
    host?.playSound('script');
  }

  function reorderSelected(toFront) {
    if (readOnly || !doc || !selectedIds.size) return;
    const keep = doc.elements.filter(e => !selectedIds.has(e.id));
    const moved = doc.elements.filter(e => selectedIds.has(e.id));
    doc.elements = toFront ? [...keep, ...moved] : [...moved, ...keep];
    pushUndo();
    render();
    markDirty();
  }

  function insertPreset(kind) {
    if (readOnly || !doc) return;
    const st = stageEl();
    const r = st.getBoundingClientRect();
    const cx = Math.round(((r.width / 2) - vp.x) / vp.zoom);
    const cy = Math.round(((r.height / 2) - vp.y) / vp.zoom);
    const baseStroke = doc.boardBg === 'dark' ? '#f5f5f7' : '#1d1d1f';
    const baseFill = doc.boardBg === 'dark' ? '#1c1c24' : '#ffffff';
    const created = [];

    if (kind === 'window') {
      const x = cx - 260, y = cy - 170;
      created.push(
        { id: nextId(), type: 'rect', x, y, w: 520, h: 340, stroke: baseStroke, fill: baseFill, strokeWidth: 2, rounded: true },
        { id: nextId(), type: 'line', x, y: y + 40, w: 520, h: 0, stroke: baseStroke, fill: 'transparent', strokeWidth: 1.5 },
        { id: nextId(), type: 'ellipse', x: x + 16, y: y + 14, w: 12, h: 12, stroke: '#ff5f57', fill: '#ff5f57', strokeWidth: 1 },
        { id: nextId(), type: 'ellipse', x: x + 36, y: y + 14, w: 12, h: 12, stroke: '#febc2e', fill: '#febc2e', strokeWidth: 1 },
        { id: nextId(), type: 'ellipse', x: x + 56, y: y + 14, w: 12, h: 12, stroke: '#28c840', fill: '#28c840', strokeWidth: 1 },
        { id: nextId(), type: 'rect', x: x + 18, y: y + 58, w: 120, h: 262, stroke: baseStroke, fill: 'rgba(78, 147, 237, 0.12)', strokeWidth: 1.5, rounded: true, text: 'Menu' },
        { id: nextId(), type: 'rect', x: x + 156, y: y + 58, w: 346, h: 150, stroke: baseStroke, fill: 'transparent', strokeWidth: 1.5, rounded: true, text: 'Contenu principal' },
        { id: nextId(), type: 'rect', x: x + 392, y: y + 278, w: 110, h: 42, stroke: '#4e93ed', fill: 'rgba(78, 147, 237, 0.18)', strokeWidth: 2, rounded: true, text: 'Valider' }
      );
    } else if (kind === 'mobile') {
      const x = cx - 125, y = cy - 230;
      created.push(
        { id: nextId(), type: 'rect', x, y, w: 250, h: 460, stroke: baseStroke, fill: baseFill, strokeWidth: 2.5, rounded: true },
        { id: nextId(), type: 'rect', x: x + 90, y: y + 12, w: 70, h: 10, stroke: baseStroke, fill: baseStroke, strokeWidth: 1, rounded: true },
        { id: nextId(), type: 'rect', x: x + 18, y: y + 44, w: 214, h: 110, stroke: '#4e93ed', fill: 'rgba(78, 147, 237, 0.16)', strokeWidth: 1.8, rounded: true, text: 'En-tête' },
        { id: nextId(), type: 'rect', x: x + 18, y: y + 172, w: 214, h: 96, stroke: baseStroke, fill: 'transparent', strokeWidth: 1.5, rounded: true, text: 'Carte 1' },
        { id: nextId(), type: 'rect', x: x + 18, y: y + 284, w: 214, h: 96, stroke: baseStroke, fill: 'transparent', strokeWidth: 1.5, rounded: true, text: 'Carte 2' },
        { id: nextId(), type: 'rect', x: x + 18, y: y + 398, w: 214, h: 44, stroke: baseStroke, fill: 'transparent', strokeWidth: 1.5, rounded: true, text: 'Onglets' }
      );
    } else if (kind === 'flow') {
      created.push(
        { id: nextId(), type: 'ellipse', x: cx - 75, y: cy - 180, w: 150, h: 58, stroke: '#4e93ed', fill: 'rgba(78, 147, 237, 0.16)', strokeWidth: 2, text: 'Début' },
        { id: nextId(), type: 'arrow', x: cx, y: cy - 122, w: 0, h: 52, stroke: baseStroke, fill: 'transparent', strokeWidth: 2 },
        { id: nextId(), type: 'diamond', x: cx - 90, y: cy - 70, w: 180, h: 110, stroke: '#ff9f0a', fill: 'rgba(255, 159, 10, 0.18)', strokeWidth: 2, text: 'Condition ?' },
        { id: nextId(), type: 'arrow', x: cx - 90, y: cy - 15, w: -95, h: 110, stroke: baseStroke, fill: 'transparent', strokeWidth: 2, text: 'Oui' },
        { id: nextId(), type: 'arrow', x: cx + 90, y: cy - 15, w: 95, h: 110, stroke: baseStroke, fill: 'transparent', strokeWidth: 2, text: 'Non' },
        { id: nextId(), type: 'rect', x: cx - 260, y: cy + 95, w: 150, h: 64, stroke: '#30d158', fill: 'rgba(48, 209, 88, 0.16)', strokeWidth: 2, rounded: true, text: 'Action A' },
        { id: nextId(), type: 'rect', x: cx + 110, y: cy + 95, w: 150, h: 64, stroke: '#ff453a', fill: 'rgba(255, 69, 58, 0.16)', strokeWidth: 2, rounded: true, text: 'Action B' }
      );
    } else {
      created.push(
        { id: nextId(), type: 'rect', x: cx - 160, y: cy - 100, w: 320, h: 200, stroke: baseStroke, fill: baseFill, strokeWidth: 2, rounded: true },
        { id: nextId(), type: 'rect', x: cx - 140, y: cy - 80, w: 280, h: 90, stroke: '#4e93ed', fill: 'rgba(78, 147, 237, 0.15)', strokeWidth: 1.5, rounded: true, text: 'Visuel / Médias' },
        { id: nextId(), type: 'text', x: cx - 140, y: cy + 28, w: 260, h: 48, stroke: baseStroke, fill: 'transparent', strokeWidth: 2, fontSize: 16, text: 'Titre de la carte\nSous-titre descriptif' }
      );
    }

    doc.elements.push(...created);
    selectedIds = new Set(created.map(c => c.id));
    setTool('select');
    pushUndo();
    render();
    markDirty();
    host?.playSound('script');
    host?.showToast('Maquette insérée');
  }

  function zoomBy(factor, cx = null, cy = null) {
    const st = stageEl();
    if (!st) return;
    const r = st.getBoundingClientRect();
    const px = cx !== null ? cx - r.left : r.width / 2;
    const py = cy !== null ? cy - r.top : r.height / 2;
    const nextZoom = Math.min(4, Math.max(0.2, vp.zoom * factor));
    const scale = nextZoom / vp.zoom;
    vp.x = px - (px - vp.x) * scale;
    vp.y = py - (py - vp.y) * scale;
    vp.zoom = nextZoom;
    applyWorldTransform();
    render();
  }

  function resetZoom() {
    vp = { x: 0, y: 0, zoom: 1 };
    render();
  }

  function zoomToFit() {
    if (!doc || !doc.elements || !doc.elements.length) { resetZoom(); return; }
    const box = getCombinedBBox(doc.elements);
    const st = stageEl();
    const r = st.getBoundingClientRect();
    const pad = 70;
    const zx = (r.width - pad * 2) / Math.max(box.w, 60);
    const zy = (r.height - pad * 2) / Math.max(box.h, 60);
    vp.zoom = Math.min(1.5, Math.max(0.25, Math.min(zx, zy)));
    vp.x = r.width / 2 - (box.x + box.w / 2) * vp.zoom;
    vp.y = r.height / 2 - (box.y + box.h / 2) * vp.zoom;
    render();
  }

  function buildStandaloneSvgString() {
    const els = doc?.elements || [];
    const box = els.length ? getCombinedBBox(els) : { x: 0, y: 0, w: 800, h: 520 };
    const pad = 36;
    const vx = Math.floor(box.x - pad), vy = Math.floor(box.y - pad);
    const vw = Math.ceil(box.w + pad * 2), vh = Math.ceil(box.h + pad * 2);
    const bgHex = doc?.boardBg === 'transparent'
      ? null
      : doc?.boardBg === 'dark'
        ? '#141418'
        : doc?.boardBg === 'blueprint'
          ? '#0b3d91'
          : doc?.boardBg === 'blueprint-light'
            ? '#f0f6ff'
            : '#ffffff';
    const rootSvg = svgNode('svg', {
      xmlns: SVG_NS,
      viewBox: `${vx} ${vy} ${vw} ${vh}`,
      width: vw,
      height: vh
    });
    if (bgHex) rootSvg.appendChild(svgNode('rect', { x: vx, y: vy, width: vw, height: vh, fill: bgHex }));
    els.forEach(el => rootSvg.appendChild(createElementSvg(el, true)));
    return `<?xml version="1.0" encoding="UTF-8"?>\n` + new XMLSerializer().serializeToString(rootSvg);
  }

  function renderPngDataUrl(callback) {
    const svgStr = buildStandaloneSvgString();
    const els = doc?.elements || [];
    const box = els.length ? getCombinedBBox(els) : { x: 0, y: 0, w: 800, h: 520 };
    const w = Math.max(200, Math.ceil(box.w + 72));
    const h = Math.max(150, Math.ceil(box.h + 72));
    const scale = 2;
    const img = new Image();
    const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = w * scale;
      canvas.height = h * scale;
      const ctx = canvas.getContext('2d');
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      callback(canvas.toDataURL('image/png'));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      host?.showToast('Erreur de rendu PNG');
    };
    img.src = url;
  }

  function bindEvents() {
    const st = stageEl();
    const svg = svgEl();
    if (!st || !svg) return;

    buildSwatches();

    document.getElementById('drawTitle')?.addEventListener('input', (e) => {
      if (!doc || readOnly) return;
      doc.title = e.target.value.trim() || 'Tableau blanc';
      host?.syncTitle?.(doc.id, doc.title);
      markDirty();
    });

    document.getElementById('drawBgSelect')?.addEventListener('change', (e) => {
      if (!doc) return;
      doc.boardBg = e.target.value;
      applyStageBg();
      render();
      markDirty();
    });

    document.getElementById('btnDrawSnap')?.addEventListener('click', (e) => {
      snapEnabled = !snapEnabled;
      e.currentTarget.classList.toggle('on', snapEnabled);
      host?.showToast(snapEnabled ? 'Aimant grille 20px activé' : 'Aimant désactivé');
    });

    document.getElementById('btnDrawUndo')?.addEventListener('click', undo);
    document.getElementById('btnDrawRedo')?.addEventListener('click', redo);
    document.getElementById('btnDrawZoomIn')?.addEventListener('click', () => zoomBy(1.2));
    document.getElementById('btnDrawZoomOut')?.addEventListener('click', () => zoomBy(1 / 1.2));
    document.getElementById('btnDrawZoomReset')?.addEventListener('click', resetZoom);
    document.getElementById('btnDrawFit')?.addEventListener('click', zoomToFit);

    document.getElementById('btnDrawDup')?.addEventListener('click', duplicateSelected);
    document.getElementById('btnDrawDelSel')?.addEventListener('click', deleteSelected);
    document.getElementById('btnDrawFront')?.addEventListener('click', () => reorderSelected(true));
    document.getElementById('btnDrawBack')?.addEventListener('click', () => reorderSelected(false));

    document.getElementById('drawStrokeCustom')?.addEventListener('input', (e) => setStrokeColor(e.target.value, true));
    document.getElementById('drawFillCustom')?.addEventListener('input', (e) => setFillColor(e.target.value, true));
    document.getElementById('btnDrawFillNone')?.addEventListener('click', () => setFillColor('transparent', true));
    document.getElementById('drawTextColorCustom')?.addEventListener('input', (e) => applyTextFormatting({ textColor: e.target.value }));
    document.getElementById('drawFontSelect')?.addEventListener('change', (e) => applyTextFormatting({ fontFamily: e.target.value }));

    document.getElementById('drawInspector')?.addEventListener('mousedown', (e) => {
      if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'SELECT') e.preventDefault();
    });

    // Apple Freeform-style Floating Selection Bubble wiring
    const bubble = document.getElementById('drawFloatingBubble');
    bubble?.addEventListener('mousedown', (e) => {
      if (e.target.tagName !== 'INPUT' && e.target.tagName !== 'SELECT') e.preventDefault();
      e.stopPropagation();
    });
    document.getElementById('dbStrokeColor')?.addEventListener('input', (e) => setStrokeColor(e.target.value, true));
    document.getElementById('dbFillColor')?.addEventListener('input', (e) => setFillColor(e.target.value, true));
    document.getElementById('dbFillNone')?.addEventListener('click', () => setFillColor('transparent', true));
    document.getElementById('dbTextColor')?.addEventListener('input', (e) => applyTextFormatting({ textColor: e.target.value }));
    document.getElementById('dbFontSelect')?.addEventListener('change', (e) => applyTextFormatting({ fontFamily: e.target.value }));
    document.getElementById('dbTextDec')?.addEventListener('click', () => applyTextFormatting({ deltaSize: -2 }));
    document.getElementById('dbTextInc')?.addEventListener('click', () => applyTextFormatting({ deltaSize: 2 }));
    document.getElementById('dbBold')?.addEventListener('click', () => applyTextFormatting({ toggleBold: true }));
    document.getElementById('dbItalic')?.addEventListener('click', () => applyTextFormatting({ toggleItalic: true }));
    document.getElementById('dbAlignLeft')?.addEventListener('click', () => applyTextFormatting({ textAlign: 'left' }));
    document.getElementById('dbAlignCenter')?.addEventListener('click', () => applyTextFormatting({ textAlign: 'center' }));
    document.getElementById('dbAlignRight')?.addEventListener('click', () => applyTextFormatting({ textAlign: 'right' }));
    document.getElementById('dbOpacity')?.addEventListener('input', (e) => {
      const val = Math.max(0.1, Math.min(1, (parseInt(e.target.value, 10) || 100) / 100));
      styleState.opacity = val;
      if (selectedIds.size && !readOnly) {
        getSelectedElements().forEach(el => { el.opacity = val; });
        render(); markDirty();
      }
    });
    document.getElementById('dbOpacity')?.addEventListener('change', () => { pushUndo(); markDirty(); });
    document.getElementById('dbTblAddRow')?.addEventListener('click', () => mutateSelectedTable('addRow'));
    document.getElementById('dbTblDelRow')?.addEventListener('click', () => mutateSelectedTable('delRow'));
    document.getElementById('dbTblAddCol')?.addEventListener('click', () => mutateSelectedTable('addCol'));
    document.getElementById('dbTblDelCol')?.addEventListener('click', () => mutateSelectedTable('delCol'));
    document.getElementById('dbFront')?.addEventListener('click', () => reorderSelected(true));
    document.getElementById('dbBack')?.addEventListener('click', () => reorderSelected(false));
    document.getElementById('dbDup')?.addEventListener('click', duplicateSelected);
    document.getElementById('dbDel')?.addEventListener('click', deleteSelected);
    document.getElementById('btnDrawTextDec')?.addEventListener('click', () => applyTextFormatting({ deltaSize: -2 }));
    document.getElementById('btnDrawTextInc')?.addEventListener('click', () => applyTextFormatting({ deltaSize: 2 }));
    document.getElementById('btnDrawBold')?.addEventListener('click', () => applyTextFormatting({ toggleBold: true }));
    document.getElementById('btnDrawItalic')?.addEventListener('click', () => applyTextFormatting({ toggleItalic: true }));

    document.querySelectorAll('#drawInspector .draw-w-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        const w = parseInt(btn.dataset.drawW, 10) || 2;
        styleState.strokeWidth = w;
        document.querySelectorAll('#drawInspector .draw-w-btn').forEach(b => b.classList.toggle('active', b === btn));
        if (selectedIds.size && !readOnly) {
          getSelectedElements().forEach(el => {
            el.strokeWidth = w;
          });
          pushUndo(); render(); markDirty();
        }
      });
    });

    document.getElementById('btnDrawDash')?.addEventListener('click', (e) => {
      styleState.dashed = !styleState.dashed;
      e.currentTarget.classList.toggle('active', styleState.dashed);
      if (selectedIds.size && !readOnly) {
        getSelectedElements().forEach(el => { el.dashed = styleState.dashed; });
        pushUndo(); render(); markDirty();
      }
    });

    document.getElementById('btnDrawRound')?.addEventListener('click', (e) => {
      styleState.rounded = !styleState.rounded;
      e.currentTarget.classList.toggle('active', styleState.rounded);
      if (selectedIds.size && !readOnly) {
        getSelectedElements().forEach(el => { el.rounded = styleState.rounded; });
        pushUndo(); render(); markDirty();
      }
    });

    document.querySelectorAll('#drawToolDock [data-draw-tool]').forEach(b => {
      b.addEventListener('click', () => setTool(b.dataset.drawTool));
    });
    document.getElementById('btnDrawImg')?.addEventListener('click', () => host?.triggerImagePicker?.('draw'));

    // Popovers (Presets & Export)
    const presetPop = document.getElementById('drawPresetPopover');
    const expPop = document.getElementById('drawExportPopover');
    document.getElementById('btnDrawPresets')?.addEventListener('click', (e) => {
      e.stopPropagation();
      window.OsmiumLiquid?.closeAnimated?.(expPop);
      if (presetPop?.classList.contains('open') && !presetPop.classList.contains('is-closing')) {
        window.OsmiumLiquid?.closeAnimated?.(presetPop);
      } else if (presetPop) {
        presetPop.classList.remove('is-closing');
        presetPop.classList.add('open');
        window.OsmiumLiquid?.setOriginFromTrigger?.(presetPop, e.currentTarget);
      }
    });
    document.getElementById('btnDrawExport')?.addEventListener('click', (e) => {
      e.stopPropagation();
      window.OsmiumLiquid?.closeAnimated?.(presetPop);
      if (expPop?.classList.contains('open') && !expPop.classList.contains('is-closing')) {
        window.OsmiumLiquid?.closeAnimated?.(expPop);
      } else if (expPop) {
        expPop.classList.remove('is-closing');
        expPop.classList.add('open');
        window.OsmiumLiquid?.setOriginFromTrigger?.(expPop, e.currentTarget);
      }
    });
    document.querySelectorAll('[data-draw-preset]').forEach(b => {
      b.addEventListener('click', () => {
        presetPop?.classList.remove('open', 'is-closing');
        insertPreset(b.dataset.drawPreset);
      });
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest('#drawPresetPopover') && !e.target.closest('#btnDrawPresets')) window.OsmiumLiquid?.closeAnimated?.(presetPop);
      if (!e.target.closest('#drawExportPopover') && !e.target.closest('#btnDrawExport')) window.OsmiumLiquid?.closeAnimated?.(expPop);
    });

    document.getElementById('expDrawAi')?.addEventListener('click', () => {
      expPop?.classList.remove('open', 'is-closing');
      host?.openAiExport?.(doc);
    });
    document.getElementById('expDrawSvg')?.addEventListener('click', () => {
      expPop?.classList.remove('open');
      host?.postNative?.({ action: 'saveFile', name: doc?.title || 'Dessin', content: buildStandaloneSvgString(), ext: '.svg' });
    });
    document.getElementById('expDrawJson')?.addEventListener('click', () => {
      expPop?.classList.remove('open');
      host?.postNative?.({ action: 'saveFile', name: doc?.title || 'Dessin', content: JSON.stringify(doc, null, 2), ext: '.osmiumdraw' });
    });
    document.getElementById('expDrawPng')?.addEventListener('click', () => {
      expPop?.classList.remove('open');
      renderPngDataUrl((dataUrl) => {
        host?.postNative?.({ action: 'saveBinaryFile', name: doc?.title || 'Dessin', dataUrl, ext: '.png' });
      });
    });
    document.getElementById('btnDrawToWrite')?.addEventListener('click', () => {
      if (!doc || !(doc.elements || []).length) { host?.showToast('Ajoutez d’abord des formes sur la toile'); return; }
      renderPngDataUrl((dataUrl) => {
        host?.insertIntoWrite?.(dataUrl, doc.title);
      });
    });

    // Inline editor events
    inlineEd()?.addEventListener('input', () => {
      const ed = inlineEd();
      if (!ed) return;
      ed.style.height = 'auto';
      ed.style.height = Math.max(42, ed.scrollHeight) + 'px';
    });
    inlineEd()?.addEventListener('blur', () => commitInlineTextEditor(true));
    inlineEd()?.addEventListener('keydown', (e) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault(); applyTextFormatting({ toggleBold: true }); return;
      }
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'i') {
        e.preventDefault(); applyTextFormatting({ toggleItalic: true }); return;
      }
      if (e.key === 'Escape' || (e.key === 'Enter' && e.ctrlKey)) {
        e.preventDefault();
        commitInlineTextEditor(false);
      }
    });

    // Pointer / Mouse interactions on SVG
    svg.addEventListener('mousedown', (e) => {
      if (editingElId) commitInlineTextEditor();
      if (!doc) return;

      // Middle click or Space+Drag or Pan tool -> pan
      if (e.button === 1 || spaceHeld || tool === 'pan') {
        e.preventDefault();
        action = { kind: 'pan', sx: e.clientX, sy: e.clientY, vx: vp.x, vy: vp.y };
        st.classList.add('is-panning');
        return;
      }
      if (e.button !== 0 || readOnly) return;

      const handleAttr = e.target.getAttribute?.('data-handle');
      const endpAttr = e.target.getAttribute?.('data-endpoint');
      const pt = clientToWorld(e.clientX, e.clientY);

      if (handleAttr && selectedIds.size >= 1) {
        const selEls = getSelectedElements();
        const origBox = getCombinedBBox(selEls);
        selEls.forEach(el => {
          el._origBox = getElBBox(el);
          el._origDelta = { w: el.w, h: el.h };
          if (el.points) el._origPoints = el.points.map(p => [...p]);
        });
        action = { kind: 'resize', handle: handleAttr, origBox, sx: pt.x, sy: pt.y };
        return;
      }

      if (endpAttr && selectedIds.size === 1) {
        const el = getSelectedElements()[0];
        action = { kind: 'endpoint', endpoint: endpAttr, el, ox: el.x, oy: el.y, ow: el.w, oh: el.h };
        return;
      }

      if (tool === 'eraser') {
        action = { kind: 'erase', erased: false };
        const hit = hitTestElement(pt.x, pt.y);
        if (hit) {
          doc.elements = doc.elements.filter(x => x.id !== hit.id);
          selectedIds.delete(hit.id);
          action.erased = true;
          render();
        }
        return;
      }

      if (tool === 'select') {
        const hit = hitTestElement(pt.x, pt.y);
        if (hit) {
          const now = Date.now();
          const isDbl = lastClickInfo.id === hit.id && (now - lastClickInfo.time) < 380 && Math.hypot(e.clientX - lastClickInfo.x, e.clientY - lastClickInfo.y) < 8;
          lastClickInfo = { id: hit.id, time: now, x: e.clientX, y: e.clientY };
          if (isDbl && !readOnly) {
            e.preventDefault();
            e.stopPropagation();
            selectedIds = new Set([hit.id]);
            if (hit.type === 'table') {
              const bb = getElBBox(hit);
              const c = Math.max(0, Math.min((hit.cols || 3) - 1, Math.floor((pt.x - bb.x) / (bb.w / (hit.cols || 3)))));
              const r = Math.max(0, Math.min((hit.rows || 3) - 1, Math.floor((pt.y - bb.y) / (bb.h / (hit.rows || 3)))));
              openInlineTextEditor(hit, false, { r, c });
            } else if (['text', 'sticky', 'rect', 'ellipse', 'diamond', 'line', 'arrow'].includes(hit.type)) {
              openInlineTextEditor(hit, false);
            }
            lastClickInfo.id = null;
            return;
          }
          if (e.shiftKey) {
            if (selectedIds.has(hit.id)) selectedIds.delete(hit.id);
            else selectedIds.add(hit.id);
          } else if (!selectedIds.has(hit.id)) {
            selectedIds = new Set([hit.id]);
          }
          const selEls = getSelectedElements();
          selEls.forEach(el => {
            el._startX = el.x; el._startY = el.y;
            if (el.points) el._startPts = el.points.map(p => [...p]);
          });
          render();
          action = { kind: 'move', sx: pt.x, sy: pt.y, moved: false };
        } else {
          if (!e.shiftKey) { selectedIds.clear(); render(); }
          action = { kind: 'marquee', sx: pt.x, sy: pt.y };
        }
        return;
      }

      if (tool === 'table') {
        e.preventDefault();
        e.stopPropagation();
        const tbl = {
          id: nextId(), type: 'table', x: maybeSnap(pt.x), y: maybeSnap(pt.y), w: 390, h: 138,
          rows: 3, cols: 3,
          cells: [['Colonne 1', 'Colonne 2', 'Colonne 3'], ['', '', ''], ['', '', '']],
          stroke: isDarkBoardBg() ? 'rgba(255,255,255,0.22)' : 'rgba(0,0,0,0.18)',
          fill: isDarkBoardBg() ? 'rgba(76,139,255,0.2)' : 'rgba(47,107,255,0.1)',
          strokeWidth: 1.5, rounded: true, fontFamily: 'sans', fontSize: 13
        };
        doc.elements.push(tbl);
        selectedIds = new Set([tbl.id]);
        setTool('select');
        pushUndo();
        render();
        markDirty();
        host?.playSound?.('script');
        return;
      }

      if (tool === 'text') {
        e.preventDefault();
        e.stopPropagation();
        const el = {
          id: nextId(), type: 'text', x: maybeSnap(pt.x), y: maybeSnap(pt.y), w: 180, h: 42,
          stroke: styleState.stroke, fill: 'transparent', strokeWidth: styleState.strokeWidth,
          fontFamily: styleState.fontFamily || 'sans',
          fontSize: styleState.fontSize || 15,
          bold: styleState.bold,
          italic: styleState.italic,
          text: ''
        };
        doc.elements.push(el);
        selectedIds = new Set([el.id]);
        setTool('select');
        openInlineTextEditor(el, true);
        return;
      }

      if (tool === 'pen' || tool === 'marker') {
        const draft = {
          id: nextId(), type: tool,
          points: [[pt.x, pt.y]],
          stroke: styleState.stroke, strokeWidth: styleState.strokeWidth,
          dashed: styleState.dashed
        };
        action = {
          kind: 'draw', el: draft,
          rawPoints: [[pt.x, pt.y]],
          smoothPos: [pt.x, pt.y],
          usedSmooth: e.shiftKey,
          anchorScreen: { x: e.clientX, y: e.clientY },
          quickTimer: null,
          snap: null
        };
        if (e.shiftKey) showModePill('✦ Lissage Pro (Maj)');
        renderPreview(draft);
        return;
      }

      // Geometric shape / sticky / line / arrow drag creation
      const sx = maybeSnap(pt.x), sy = maybeSnap(pt.y);
      const draft = {
        id: nextId(), type: tool, x: sx, y: sy, w: 0, h: 0,
        stroke: styleState.stroke,
        fill: tool === 'sticky' ? (styleState.fill !== 'transparent' ? styleState.fill : '#fef08a') : styleState.fill,
        strokeWidth: styleState.strokeWidth,
        dashed: styleState.dashed,
        rounded: styleState.rounded
      };
      action = { kind: 'draw', el: draft, sx, sy };
      renderPreview(draft);
    });

    svg.addEventListener('dblclick', (e) => {
      if (readOnly || !doc) return;
      e.preventDefault();
      e.stopPropagation();
      const pt = clientToWorld(e.clientX, e.clientY);
      const hit = hitTestElement(pt.x, pt.y, true);
      if (hit && ['text', 'sticky', 'rect', 'ellipse', 'diamond', 'line', 'arrow'].includes(hit.type)) {
        selectedIds = new Set([hit.id]);
        openInlineTextEditor(hit, false);
      } else if (!hit && tool === 'select') {
        const el = {
          id: nextId(), type: 'text', x: maybeSnap(pt.x), y: maybeSnap(pt.y), w: 180, h: 42,
          stroke: styleState.stroke, fill: 'transparent', strokeWidth: styleState.strokeWidth,
          fontSize: styleState.fontSize || 15, bold: styleState.bold, italic: styleState.italic, text: ''
        };
        doc.elements.push(el);
        selectedIds = new Set([el.id]);
        openInlineTextEditor(el, true);
      }
    });

    window.addEventListener('mousemove', (e) => {
      if (!action) return;
      if (action.kind === 'pan') {
        vp.x = action.vx + (e.clientX - action.sx);
        vp.y = action.vy + (e.clientY - action.sy);
        applyWorldTransform();
        return;
      }
      const pt = clientToWorld(e.clientX, e.clientY);
      if (action.kind === 'erase') {
        const hit = hitTestElement(pt.x, pt.y);
        if (hit) {
          doc.elements = doc.elements.filter(x => x.id !== hit.id);
          selectedIds.delete(hit.id);
          action.erased = true;
          render();
        }
        return;
      }
      if (action.kind === 'move') {
        const dx = maybeSnap(pt.x - action.sx), dy = maybeSnap(pt.y - action.sy);
        if (dx !== 0 || dy !== 0) action.moved = true;
        getSelectedElements().forEach(el => {
          if (el.points) el.points = el._startPts.map(([px, py]) => [px + dx, py + dy]);
          else { el.x = el._startX + dx; el.y = el._startY + dy; }
        });
        render();
        return;
      }
      if (action.kind === 'resize') {
        const ob = action.origBox;
        let x1 = ob.x, y1 = ob.y, x2 = ob.x + ob.w, y2 = ob.y + ob.h;
        const dx = pt.x - action.sx, dy = pt.y - action.sy;
        const h = action.handle;
        if (h.includes('w')) x1 = Math.min(x2 - 12, x1 + dx);
        if (h.includes('e')) x2 = Math.max(x1 + 12, x2 + dx);
        if (h.includes('n')) y1 = Math.min(y2 - 12, y1 + dy);
        if (h.includes('s')) y2 = Math.max(y1 + 12, y2 + dy);
        const nb = { x: maybeSnap(x1), y: maybeSnap(y1), w: Math.max(12, maybeSnap(x2 - x1)), h: Math.max(12, maybeSnap(y2 - y1)) };
        getSelectedElements().forEach(el => applyScaleToElement(el, ob, nb));
        render();
        return;
      }
      if (action.kind === 'endpoint') {
        const el = action.el;
        const tx = maybeSnap(pt.x), ty = maybeSnap(pt.y);
        if (action.endpoint === 'start') {
          const ex = action.ox + action.ow, ey = action.oy + action.oh;
          el.x = tx; el.y = ty; el.w = ex - tx; el.h = ey - ty;
        } else {
          el.w = tx - el.x; el.h = ty - el.y;
        }
        render();
        return;
      }
      if (action.kind === 'marquee') {
        const mx = Math.min(action.sx, pt.x), my = Math.min(action.sy, pt.y);
        const mw = Math.abs(pt.x - action.sx), mh = Math.abs(pt.y - action.sy);
        selLayer().innerHTML = '';
        selLayer().appendChild(svgNode('rect', {
          x: mx, y: my, width: mw, height: mh,
          fill: 'rgba(78, 147, 237, 0.12)', stroke: '#4e93ed', 'stroke-width': 1.2 / vp.zoom,
          'stroke-dasharray': `${4 / vp.zoom} ${3 / vp.zoom}`
        }));
        selectedIds.clear();
        (doc.elements || []).forEach(el => {
          const b = getElBBox(el);
          if (b.x + b.w >= mx && b.x <= mx + mw && b.y + b.h >= my && b.y <= my + mh) selectedIds.add(el.id);
        });
        return;
      }
      if (action.kind === 'draw') {
        const el = action.el;
        if (action.snap) {
          // Procreate QuickShape live resize / orient while finger/mouse still pressed!
          const s = action.snap;
          if (s.type === 'line') {
            let dx = pt.x - s.x, dy = pt.y - s.y;
            if (e.shiftKey) {
              const len = Math.hypot(dx, dy);
              const ang = Math.round(Math.atan2(dy, dx) / (Math.PI / 12)) * (Math.PI / 12);
              dx = len * Math.cos(ang);
              dy = len * Math.sin(ang);
            }
            el.w = maybeSnap(dx); el.h = maybeSnap(dy);
          } else {
            const dist = Math.hypot(pt.x - s.cx, pt.y - s.cy);
            const ratio = dist / Math.max(12, s.startRadius);
            if (s.isCircle || e.shiftKey) {
              const side = Math.max(16, maybeSnap(s.baseW * ratio));
              el.x = s.cx - side / 2; el.y = s.cy - side / 2; el.w = side; el.h = side;
            } else {
              const nw = Math.max(16, maybeSnap(s.baseW * ratio));
              const nh = Math.max(16, maybeSnap(s.baseH * ratio));
              el.x = s.cx - nw / 2; el.y = s.cy - nh / 2; el.w = nw; el.h = nh;
            }
          }
          renderPreview(el);
          return;
        }
        if (el.type === 'pen' || el.type === 'marker') {
          if (e.shiftKey) action.usedSmooth = true;
          showModePill(e.shiftKey ? '✦ Lissage Pro (Maj)' : '');
          action.rawPoints.push([pt.x, pt.y]);

          let nextPt = [pt.x, pt.y];
          if (e.shiftKey) {
            const alpha = 0.24;
            action.smoothPos = [
              action.smoothPos[0] + alpha * (pt.x - action.smoothPos[0]),
              action.smoothPos[1] + alpha * (pt.y - action.smoothPos[1])
            ];
            nextPt = action.smoothPos;
          } else {
            action.smoothPos = [pt.x, pt.y];
          }

          const last = el.points[el.points.length - 1];
          const stepMin = e.shiftKey ? 3.5 / vp.zoom : 2.2 / vp.zoom;
          if (Math.hypot(nextPt[0] - last[0], nextPt[1] - last[1]) >= stepMin) {
            el.points.push([Math.round(nextPt[0] * 10) / 10, Math.round(nextPt[1] * 10) / 10]);
            renderPreview(el);
          }

          // Procreate QuickShape hold detector (~400ms stationary -> snap!)
          if (!action.quickTimer || Math.hypot(e.clientX - action.anchorScreen.x, e.clientY - action.anchorScreen.y) > 4.5) {
            action.anchorScreen = { x: e.clientX, y: e.clientY };
            clearTimeout(action.quickTimer);
            const curAction = action;
            const shiftSnap = e.shiftKey;
            action.quickTimer = setTimeout(() => {
              if (action !== curAction || curAction.snap) return;
              const q = detectQuickShape(curAction.rawPoints, shiftSnap);
              if (!q) return;
              const startDist = Math.hypot(pt.x - q.cx, pt.y - q.cy);
              curAction.snap = {
                type: q.type, x: q.x, y: q.y, cx: q.cx, cy: q.cy,
                baseW: q.w, baseH: q.h, isCircle: q.isCircle,
                startRadius: Math.max(12, startDist)
              };
              curAction.el = {
                id: curAction.el.id, type: q.type,
                x: Math.round(q.x * 10) / 10, y: Math.round(q.y * 10) / 10,
                w: Math.round(q.w * 10) / 10, h: Math.round(q.h * 10) / 10,
                stroke: curAction.el.stroke, fill: styleState.fill,
                strokeWidth: curAction.el.strokeWidth,
                dashed: curAction.el.dashed, rounded: styleState.rounded
              };
              renderPreview(curAction.el);
              showModePill(`✦ QuickShape : ${q.label} — glisser pour ajuster`);
              host?.playSound('script');
            }, 400);
          }
        } else {
          let w = maybeSnap(pt.x - action.sx);
          let h = maybeSnap(pt.y - action.sy);
          if (e.shiftKey) {
            if (el.type === 'line' || el.type === 'arrow') {
              if (Math.abs(w) > Math.abs(h) * 2) h = 0;
              else if (Math.abs(h) > Math.abs(w) * 2) w = 0;
              else { const s = Math.max(Math.abs(w), Math.abs(h)); w = Math.sign(w || 1) * s; h = Math.sign(h || 1) * s; }
            } else {
              const s = Math.max(Math.abs(w), Math.abs(h));
              w = Math.sign(w || 1) * s;
              h = Math.sign(h || 1) * s;
            }
          }
          el.w = w; el.h = h;
          renderPreview(el);
        }
      }
    });

    window.addEventListener('mouseup', () => {
      if (!action) return;
      if (action.quickTimer) clearTimeout(action.quickTimer);
      showModePill('');
      const act = action;
      action = null;
      st.classList.remove('is-panning');

      if (act.kind === 'pan') {
        markDirty();
        return;
      }
      if (act.kind === 'erase') {
        if (act.erased) { pushUndo(); markDirty(); }
        render();
        return;
      }
      if (act.kind === 'move' || act.kind === 'resize' || act.kind === 'endpoint') {
        if (act.kind !== 'move' || act.moved) { pushUndo(); markDirty(); }
        render();
        return;
      }
      if (act.kind === 'marquee') {
        render();
        return;
      }
      if (act.kind === 'draw') {
        renderPreview(null);
        const el = act.el;
        if ((el.type === 'pen' || el.type === 'marker') && !act.snap) {
          if (el.points.length >= 2) {
            if (act.usedSmooth && el.points.length >= 3) el.points = chaikinSmooth(el.points, 2);
            doc.elements.push(el);
            selectedIds.clear();
            pushUndo();
            markDirty();
            host?.playSound('tap');
          }
        } else {
          if (!act.snap && Math.hypot(el.w, el.h) < 8) {
            if (el.type === 'sticky') { el.w = 180; el.h = 150; }
            else if (el.type === 'rect' || el.type === 'ellipse' || el.type === 'diamond') { el.w = 140; el.h = 90; }
            else if (el.type === 'line' || el.type === 'arrow') { el.w = 140; el.h = 0; }
          }
          normalizeRect(el);
          doc.elements.push(el);
          selectedIds = new Set([el.id]);
          if (el.type !== 'pen' && el.type !== 'marker' && !act.snap) setTool('select');
          pushUndo();
          markDirty();
          host?.playSound('script');
          if (el.type === 'sticky') { render(); openInlineTextEditor(el, true); return; }
        }
        render();
      }
    });

    st.addEventListener('wheel', (e) => {
      if (!doc) return;
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX, e.clientY);
      } else if (e.altKey || e.shiftKey) {
        const horiz = e.deltaX !== 0 ? e.deltaX : e.deltaY;
        vp.x -= horiz;
        applyWorldTransform();
      } else {
        vp.x -= e.deltaX;
        vp.y -= e.deltaY;
        applyWorldTransform();
      }
    }, { passive: false });
  }

  function buildDrawAiPrompt(userBrief = '') {
    const brief = (userBrief || 'Un schéma clair, moderne et bien structuré').trim();
    const bgNote = doc?.boardBg === 'blueprint'
      ? 'Fond actuel : blueprint bleu foncé (#0b3d91). Utilise des traits clairs (#ffffff, #93c5fd, #67e8f9) et du texte blanc.'
      : doc?.boardBg === 'dark'
        ? 'Fond actuel : sombre (#141418). Utilise des traits lumineux (#f5f5f7, #60a5fa, #34d399, #fbbf24) et du texte clair.'
        : 'Fond actuel : clair. Utilise des traits sobres (#1d1d1f, #2f6bff, #0d9488, #d97706) et des fonds pastel translucides (rgba(..., 0.14)).';
    return [
      'Tu es un designer UI/UX et architecte de schémas expert. Génère un schéma vectoriel pour **Osmium Draw**.',
      `Demande de l'utilisateur : ${brief}`,
      bgNote,
      '',
      'Réponds **UNIQUEMENT** avec un bloc JSON valide (sans texte inutile autour) respectant ce schéma exact :',
      '```json',
      '{',
      '  "title": "Titre court du schéma",',
      '  "boardBg": "dots",',
      '  "elements": [',
      '    { "type": "rect", "x": 80, "y": 80, "w": 200, "h": 90, "stroke": "#2f6bff", "fill": "rgba(47,107,255,0.12)", "strokeWidth": 2, "rounded": true, "text": "Switch L3", "textColor": "#1d1d1f", "fontFamily": "sans", "fontSize": 15, "bold": true },',
      '    { "type": "ellipse", "x": 380, "y": 80, "w": 160, "h": 90, "stroke": "#0d9488", "fill": "rgba(13,148,136,0.12)", "strokeWidth": 2, "text": "Routeur WAN" },',
      '    { "type": "diamond", "x": 380, "y": 240, "w": 160, "h": 110, "stroke": "#d97706", "fill": "rgba(217,119,6,0.12)", "text": "Firewall ?" },',
      '    { "type": "arrow", "x": 280, "y": 125, "w": 100, "h": 0, "stroke": "#2f6bff", "strokeWidth": 2, "text": "Trunk" },',
      '    { "type": "sticky", "x": 80, "y": 240, "w": 200, "h": 100, "fill": "#fef08a", "text": "Note importante" },',
      '    { "type": "text", "x": 80, "y": 30, "w": 420, "h": 36, "text": "Titre du schéma", "fontSize": 22, "bold": true, "fontFamily": "sans", "textColor": "#1d1d1f" }',
      '  ]',
      '}',
      '```',
      'Types autorisés : "rect", "ellipse", "diamond", "sticky", "text", "line", "arrow".',
      'Polices autorisées ("fontFamily") : "sans", "serif", "mono", "hand".',
      'boardBg autorisés : "dots", "grid", "white", "transparent", "dark", "blueprint", "blueprint-light".',
      'Pour "arrow" et "line", "w" et "h" sont le delta (x2 = x + w, y2 = y + h).',
      'Aligne proprement les blocs sur une grille espacée de 40 à 100 px sans aucun chevauchement de texte.'
    ].join('\n');
  }

  function parseAiDrawPayload(rawInput) {
    const raw = String(rawInput || '').trim();
    if (!raw) return { ok: false, error: 'Collez d’abord la réponse JSON de l’IA.' };
    let candidate = raw;
    const fence = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence) candidate = fence[1].trim();
    else {
      const firstBrace = raw.indexOf('{');
      const lastBrace = raw.lastIndexOf('}');
      if (firstBrace >= 0 && lastBrace > firstBrace) candidate = raw.slice(firstBrace, lastBrace + 1);
    }
    let parsed = null;
    try {
      parsed = JSON.parse(candidate);
    } catch {
      return { ok: false, error: 'JSON invalide. Vérifiez que vous avez copié tout le bloc JSON renvoyé par l’IA.' };
    }
    const list = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.elements) ? parsed.elements : null);
    if (!list || !list.length) {
      return { ok: false, error: 'Aucun élément trouvé (tableau "elements" vide ou absent).' };
    }
    const allowedTypes = new Set(['rect', 'ellipse', 'diamond', 'sticky', 'text', 'line', 'arrow', 'pen', 'marker']);
    const allowedBgs = new Set(['dots', 'grid', 'white', 'transparent', 'dark', 'blueprint', 'blueprint-light']);
    const cleaned = list
      .filter(el => el && allowedTypes.has(el.type))
      .map(el => {
        const out = {
          id: nextId(),
          type: el.type,
          x: Number.isFinite(Number(el.x)) ? Number(el.x) : 100,
          y: Number.isFinite(Number(el.y)) ? Number(el.y) : 100,
          w: Number.isFinite(Number(el.w)) ? Number(el.w) : (el.type === 'arrow' || el.type === 'line' ? 120 : 160),
          h: Number.isFinite(Number(el.h)) ? Number(el.h) : (el.type === 'arrow' || el.type === 'line' ? 0 : 72),
          stroke: typeof el.stroke === 'string' ? el.stroke : '#2f6bff',
          fill: typeof el.fill === 'string' ? el.fill : (el.type === 'sticky' ? '#fef08a' : 'transparent'),
          strokeWidth: Math.max(1, Math.min(12, Number(el.strokeWidth) || 2)),
          rounded: el.rounded !== false,
          dashed: !!el.dashed,
          opacity: typeof el.opacity === 'number' ? Math.max(0.1, Math.min(1, el.opacity)) : 1
        };
        if (el.text !== undefined) out.text = String(el.text);
        if (typeof el.textColor === 'string') out.textColor = el.textColor;
        if (typeof el.fontFamily === 'string' && FONT_PRESETS[el.fontFamily]) out.fontFamily = el.fontFamily;
        if (Number.isFinite(Number(el.fontSize))) out.fontSize = Math.max(10, Math.min(72, Number(el.fontSize)));
        if (el.bold) out.bold = true;
        if (el.italic) out.italic = true;
        if (typeof el.textAlign === 'string') out.textAlign = el.textAlign;
        if ((el.type === 'pen' || el.type === 'marker') && Array.isArray(el.points)) {
          out.points = el.points.filter(p => Array.isArray(p) && p.length >= 2).map(([px, py]) => [Number(px) || 0, Number(py) || 0]);
        }
        return out;
      });
    if (!cleaned.length) {
      return { ok: false, error: 'Aucun élément valide reconnu dans le JSON.' };
    }
    return {
      ok: true,
      title: typeof parsed?.title === 'string' ? parsed.title.trim() : '',
      boardBg: typeof parsed?.boardBg === 'string' && allowedBgs.has(parsed.boardBg) ? parsed.boardBg : '',
      elements: cleaned
    };
  }

  function applyAiDrawPayload(payload, mode = 'append') {
    if (!doc || readOnly || !payload?.ok) return false;
    pushUndo();
    if (mode === 'replace') {
      doc.elements = payload.elements;
      if (payload.title) {
        doc.title = payload.title;
        const ti = document.getElementById('drawTitle');
        if (ti) ti.value = payload.title;
        host?.syncTitle?.(doc.id, doc.title);
      }
      if (payload.boardBg) {
        doc.boardBg = payload.boardBg;
        applyStageBg();
      }
    } else {
      doc.elements.push(...payload.elements);
    }
    selectedIds = new Set(payload.elements.map(e => e.id));
    render();
    zoomToFit();
    markDirty();
    host?.playSound?.('save');
    host?.showToast?.(`${payload.elements.length} élément${payload.elements.length > 1 ? 's' : ''} généré${payload.elements.length > 1 ? 's' : ''} par IA`);
    return true;
  }

  window.OsmiumDraw = {
    init(bridge) {
      host = bridge;
      bindEvents();
    },
    buildDrawAiPrompt,
    parseAiDrawPayload,
    applyAiDrawPayload,
    open(drawDoc) {
      doc = drawDoc;
      if (!Array.isArray(doc.elements)) doc.elements = [];
      vp = doc.viewport ? { ...doc.viewport } : { x: 0, y: 0, zoom: 1 };
      selectedIds.clear();
      editingElId = null;
      if (inlineEd()) inlineEd().style.display = 'none';
      const titleEl = document.getElementById('drawTitle');
      if (titleEl) titleEl.value = doc.title || 'Tableau blanc';
      undoStack = [JSON.stringify(doc.elements)];
      redoStack = [];
      applyStageBg();
      updateHistoryButtons();
      render();
    },
    setReadOnly(ro) {
      readOnly = !!ro;
      const t = document.getElementById('drawTitle');
      if (t) t.readOnly = readOnly;
      updateHistoryButtons();
    },
    insertImage(dataUrl) {
      if (!doc || readOnly) return;
      const st = stageEl();
      const r = st.getBoundingClientRect();
      const cx = Math.round(((r.width / 2) - vp.x) / vp.zoom);
      const cy = Math.round(((r.height / 2) - vp.y) / vp.zoom);
      const img = new Image();
      img.onload = () => {
        const maxSide = 420;
        const scale = Math.min(1, maxSide / Math.max(img.width || 1, img.height || 1));
        const w = Math.round((img.width || 300) * scale);
        const h = Math.round((img.height || 200) * scale);
        const el = { id: nextId(), type: 'image', x: cx - w / 2, y: cy - h / 2, w, h, src: dataUrl };
        doc.elements.push(el);
        selectedIds = new Set([el.id]);
        setTool('select');
        pushUndo();
        render();
        markDirty();
      };
      img.src = dataUrl;
    },
    handleKeydown(e) {
      if (!viewEl()?.classList.contains('active')) return false;
      const k = e.key.toLowerCase();
      const isTypingText = e.target === inlineEd() || e.target?.id === 'drawTitle' || e.target?.id === 'drawAiBriefInput' || e.target?.id === 'drawAiJsonInput';
      if ((e.ctrlKey || e.metaKey) && !isTypingText) {
        if (k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return true; }
        if (k === 'y') { e.preventDefault(); redo(); return true; }
      }
      if (isTypingText || e.target?.tagName === 'INPUT' || e.target?.tagName === 'TEXTAREA') return false;
      if (e.code === 'Space' && !e.repeat) {
        e.preventDefault();
        spaceHeld = true;
        stageEl()?.classList.add('space-pan');
        return true;
      }
      if (e.ctrlKey || e.metaKey) {
        if (k === 'z') { e.preventDefault(); if (e.shiftKey) redo(); else undo(); return true; }
        if (k === 'y') { e.preventDefault(); redo(); return true; }
        if (k === 'd') { e.preventDefault(); duplicateSelected(); return true; }
        if (k === 'a') { e.preventDefault(); selectedIds = new Set((doc?.elements || []).map(x => x.id)); render(); return true; }
        if (k === 'c') { clipboard = cloneElements(getSelectedElements()); return true; }
        if (k === 'v' && clipboard.length && !readOnly) {
          e.preventDefault();
          const clones = cloneElements(clipboard).map(c => {
            c.id = nextId();
            if (c.points) c.points = c.points.map(([x, y]) => [x + 28, y + 28]);
            if (typeof c.x === 'number') { c.x += 28; c.y += 28; }
            return c;
          });
          doc.elements.push(...clones);
          selectedIds = new Set(clones.map(c => c.id));
          pushUndo(); render(); markDirty();
          return true;
        }
        return false;
      }
      if (e.key === 'Delete' || e.key === 'Backspace') { e.preventDefault(); deleteSelected(); return true; }
      if (e.key === 'Escape') { selectedIds.clear(); render(); return true; }
      if (selectedIds.size && !readOnly && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === 'ArrowLeft' ? -step : e.key === 'ArrowRight' ? step : 0;
        const dy = e.key === 'ArrowUp' ? -step : e.key === 'ArrowDown' ? step : 0;
        getSelectedElements().forEach(el => {
          if (typeof el.x === 'number') el.x += dx;
          if (typeof el.y === 'number') el.y += dy;
          if (Array.isArray(el.points)) el.points = el.points.map(([px, py]) => [px + dx, py + dy]);
        });
        pushUndo();
        render();
        markDirty();
        return true;
      }
      const toolMap = { v: 'select', h: 'pan', p: 'pen', m: 'marker', e: 'eraser', r: 'rect', o: 'ellipse', d: 'diamond', l: 'line', a: 'arrow', t: 'text', n: 'sticky' };
      if (toolMap[k]) { e.preventDefault(); setTool(toolMap[k]); return true; }
      if (k === 'i') { e.preventDefault(); host?.triggerImagePicker?.('draw'); return true; }
      if (e.key === '0') { e.preventDefault(); resetZoom(); return true; }
      return false;
    },
    handleKeyup(e) {
      if (e.code === 'Space') {
        spaceHeld = false;
        stageEl()?.classList.remove('space-pan');
      }
    },
    contextActions() {
      const hasSel = selectedIds.size > 0;
      return [
        ...(hasSel ? [
          { label: 'Dupliquer', kbd: 'Ctrl+D', run: duplicateSelected },
          { label: 'Premier plan', run: () => reorderSelected(true) },
          { label: 'Arrière-plan', run: () => reorderSelected(false) },
          { label: 'Supprimer la sélection', kbd: 'Suppr', danger: true, run: deleteSelected },
          '---'
        ] : []),
        { label: 'Tout sélectionner', kbd: 'Ctrl+A', run: () => { selectedIds = new Set((doc?.elements || []).map(x => x.id)); render(); } },
        { label: 'Tout cadrer à l’écran', run: zoomToFit },
        { label: 'Réinitialiser le zoom (100%)', kbd: '0', run: resetZoom },
        { label: 'Importer une image', kbd: 'I', run: () => host?.triggerImagePicker?.('draw') }
      ];
    },
    _geo: { detectQuickShape, chaikinSmooth, hitTestElement, openInlineTextEditor, commitInlineTextEditor, applyTextFormatting, resolveFontCss, isDarkBoardBg, parseAiDrawPayload, buildDrawAiPrompt }
  };
})();
