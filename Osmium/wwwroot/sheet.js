(() => {
  const FORMULA_DOCS = [
    ['SUM(plage)', 'Somme des nombres'],
    ['AVG(plage)', 'Moyenne arithmétique'],
    ['MIN(plage)', 'Valeur minimale'],
    ['MAX(plage)', 'Valeur maximale'],
    ['MEDIAN(plage)', 'Médiane statistique'],
    ['STDEV(plage)', 'Écart-type'],
    ['COUNT(plage)', 'Nombre de valeurs numériques'],
    ['COUNTA(plage)', 'Cellules non vides'],
    ['IF(cond, vrai, faux)', 'Condition logique SI'],
    ['COUNTIF(plage, crit)', 'Compter selon critère'],
    ['SUMIF(plage, crit, som)', 'Somme conditionnelle'],
    ['VLOOKUP(val, plage, col)', 'Recherche verticale'],
    ['ROUND(x, dec)', 'Arrondir un nombre'],
    ['SQRT(x)', 'Racine carrée'],
    ['POW(x, y)', 'Puissance x^y'],
    ['ABS(x)', 'Valeur absolue'],
    ['CONCAT(a, b, ...)', 'Assembler du texte'],
    ['UPPER(txt)', 'Majuscules'],
    ['LOWER(txt)', 'Minuscules'],
    ['LEN(txt)', 'Longueur du texte'],
    ['TODAY()', 'Date du jour'],
    ['NOW()', 'Date et heure actuelles']
  ];

  let host = null;
  let activeWorkbook = null;
  let activeSheetIdx = 0;
  let anchorCell = 'A1';
  let endCell = 'A1';
  let isDragging = false;
  let isMovingRange = false;
  let moveOriginRef = 'A1';
  let moveTargetRef = 'A1';
  let isReadOnly = false;
  let undoHist = [];
  let redoHist = [];
  let currentChartType = 'bar';

  function colToIdx(col) {
    let n = 0;
    for (let i = 0; i < col.length; i++) n = n * 26 + (col.charCodeAt(i) - 64);
    return n - 1;
  }

  function idxToCol(idx) {
    let s = '';
    let n = idx + 1;
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  }

  function parseRef(ref) {
    const m = String(ref).toUpperCase().match(/^\$?([A-Z]+)\$?(\d+)$/);
    if (!m) return null;
    return { c: colToIdx(m[1]), r: parseInt(m[2], 10) };
  }

  function ensureWorkbook(item) {
    if (!item.sheets || !item.sheets.length) {
      item.sheets = [{
        name: 'Feuille 1',
        cells: item.cells || {},
        styles: item.styles || {},
        images: item.images || {},
        cols: item.cols || 16,
        rows: item.rows || 35,
        frozenRow: false,
        condRules: []
      }];
      delete item.cells; delete item.styles; delete item.images;
    }
    return item.sheets[activeSheetIdx] || item.sheets[0];
  }

  function getSheetByName(name) {
    if (!activeWorkbook || !activeWorkbook.sheets) return null;
    const clean = name.replace(/^'|'$/g, '').toLowerCase();
    return activeWorkbook.sheets.find(s => s.name.toLowerCase() === clean) || null;
  }

  function getRangeRefs(startStr, endStr) {
    const a = parseRef(startStr), b = parseRef(endStr);
    if (!a || !b) return [];
    const out = [];
    for (let r = Math.min(a.r, b.r); r <= Math.max(a.r, b.r); r++) {
      for (let c = Math.min(a.c, b.c); c <= Math.max(a.c, b.c); c++) {
        out.push(idxToCol(c) + r);
      }
    }
    return out;
  }

  function getSelectedRefs() {
    return getRangeRefs(anchorCell, endCell);
  }

  // --- Safe Formula Engine (Tokenizer + Recursive Descent, Zero eval) ---
  function tokenize(expr) {
    const tokens = [];
    let i = 0;
    while (i < expr.length) {
      const ch = expr[i];
      if (/\s/.test(ch)) { i++; continue; }
      if (ch === '"') {
        let j = i + 1, str = '';
        while (j < expr.length && expr[j] !== '"') str += expr[j++];
        tokens.push({ type: 'str', val: str });
        i = j + 1;
        continue;
      }
      if (expr.slice(i, i + 2).match(/^(>=|<=|<>|!=)/)) {
        tokens.push({ type: 'op', val: expr.slice(i, i + 2) });
        i += 2; continue;
      }
      if ('+-*/^(),:><='.includes(ch)) {
        tokens.push({ type: ch === ',' || ch === ';' ? 'sep' : 'op', val: ch });
        i++; continue;
      }
      if (ch === ';') { tokens.push({ type: 'sep', val: ';' }); i++; continue; }
      if (/[0-9.]/.test(ch)) {
        const m = expr.slice(i).match(/^\d+(\.\d+)?/);
        tokens.push({ type: 'num', val: parseFloat(m[0]) });
        i += m[0].length; continue;
      }
      const refSheet = expr.slice(i).match(/^('[^']+'|[A-Za-z0-9_]+)!\$?[A-Za-z]+\$?\d+/);
      if (refSheet) {
        tokens.push({ type: 'sref', val: refSheet[0] });
        i += refSheet[0].length; continue;
      }
      const ident = expr.slice(i).match(/^\$?[A-Za-z_À-ÿ][A-Za-z0-9_.À-ÿ\$]*/);
      if (ident) {
        tokens.push({ type: 'id', val: ident[0] });
        i += ident[0].length; continue;
      }
      i++;
    }
    return tokens;
  }

  function evalFormula(expr, sheet, visited) {
    const tokens = tokenize(expr);
    let pos = 0;
    const peek = () => tokens[pos];
    const next = () => tokens[pos++];

    function toNum(v) {
      if (typeof v === 'number') return v;
      if (typeof v === 'boolean') return v ? 1 : 0;
      const n = parseFloat(String(v).replace(',', '.'));
      return isNaN(n) ? 0 : n;
    }

    function matchCrit(val, crit) {
      const cStr = String(crit ?? '');
      const m = cStr.match(/^(>=|<=|<>|>|<|=)(.+)$/);
      if (m) {
        const op = m[1], rhs = m[2].trim();
        const lv = parseFloat(val), rv = parseFloat(rhs);
        const bothNum = !isNaN(lv) && !isNaN(rv);
        const a = bothNum ? lv : String(val).toLowerCase();
        const b = bothNum ? rv : rhs.toLowerCase();
        if (op === '>') return a > b;
        if (op === '<') return a < b;
        if (op === '>=') return a >= b;
        if (op === '<=') return a <= b;
        if (op === '<>') return a !== b;
        return a === b;
      }
      return String(val).toLowerCase() === cStr.toLowerCase();
    }

    function expandArgAsValues() {
      const t0 = peek();
      const t1 = tokens[pos + 1];
      if (t0 && (t0.type === 'id' || t0.type === 'sref') && t1 && t1.val === ':') {
        next(); next();
        const t2 = next();
        let targetSheet = sheet;
        let aStr = t0.val;
        if (t0.type === 'sref') {
          const [sName, cRef] = t0.val.split('!');
          targetSheet = getSheetByName(sName) || sheet;
          aStr = cRef;
        }
        const bStr = t2?.val.includes('!') ? t2.val.split('!')[1] : (t2?.val || aStr);
        const refs = getRangeRefs(aStr, bStr);
        return { isRange: true, sheet: targetSheet, refs, vals: refs.map(r => resolveCell(r, targetSheet, visited)) };
      }
      const v = parseCompare();
      return { isRange: false, vals: [v] };
    }

    function parseCompare() {
      let left = parseAdd();
      while (peek() && ['=', '>', '<', '>=', '<=', '<>', '!='].includes(peek().val)) {
        const op = next().val;
        const right = parseAdd();
        if (op === '=') left = left == right;
        else if (op === '<>' || op === '!=') left = left != right;
        else if (op === '>') left = toNum(left) > toNum(right);
        else if (op === '<') left = toNum(left) < toNum(right);
        else if (op === '>=') left = toNum(left) >= toNum(right);
        else if (op === '<=') left = toNum(left) <= toNum(right);
      }
      return left;
    }

    function parseAdd() {
      let left = parseMul();
      while (peek() && (peek().val === '+' || peek().val === '-')) {
        const op = next().val;
        const right = parseMul();
        left = op === '+' ? toNum(left) + toNum(right) : toNum(left) - toNum(right);
      }
      return left;
    }

    function parseMul() {
      let left = parsePow();
      while (peek() && (peek().val === '*' || peek().val === '/')) {
        const op = next().val;
        const right = parsePow();
        left = op === '*' ? toNum(left) * toNum(right) : (toNum(right) === 0 ? '#DIV/0!' : toNum(left) / toNum(right));
      }
      return left;
    }

    function parsePow() {
      let left = parseUnary();
      while (peek() && peek().val === '^') {
        next();
        left = Math.pow(toNum(left), toNum(parseUnary()));
      }
      return left;
    }

    function parseUnary() {
      if (peek()?.val === '-') { next(); return -toNum(parsePrimary()); }
      if (peek()?.val === '+') { next(); return toNum(parsePrimary()); }
      return parsePrimary();
    }

    function parsePrimary() {
      const t = next();
      if (!t) return '';
      if (t.type === 'num' || t.type === 'str') return t.val;
      if (t.val === '(') {
        const v = parseCompare();
        if (peek()?.val === ')') next();
        return v;
      }
      if (t.type === 'sref') {
        const [sName, cRef] = t.val.split('!');
        const targetSheet = getSheetByName(sName);
        return targetSheet ? resolveCell(cRef.replace(/\$/g, '').toUpperCase(), targetSheet, visited) : '#REF!';
      }
      if (t.type === 'id') {
        const name = t.val.toUpperCase();
        if (peek()?.val === '(') {
          next();
          const args = [];
          while (peek() && peek().val !== ')') {
            args.push(expandArgAsValues());
            if (peek()?.type === 'sep') next();
          }
          if (peek()?.val === ')') next();
          return callFn(name, args);
        }
        if (name === 'TRUE' || name === 'VRAI') return true;
        if (name === 'FALSE' || name === 'FAUX') return false;
        const cleanRef = name.replace(/\$/g, '');
        if (/^[A-Z]+\d+$/.test(cleanRef)) return resolveCell(cleanRef, sheet, visited);
        return t.val;
      }
      return '';
    }

    function flatNums(args) {
      const nums = [];
      args.forEach(a => a.vals.forEach(v => {
        if (v !== '' && v !== null && typeof v !== 'boolean') {
          const n = parseFloat(String(v).replace(',', '.'));
          if (!isNaN(n)) nums.push(n);
        }
      }));
      return nums;
    }

    function callFn(fn, args) {
      const nums = () => flatNums(args);
      switch (fn) {
        case 'SUM': case 'SOMME': return nums().reduce((a, b) => a + b, 0);
        case 'AVG': case 'AVERAGE': case 'MOYENNE': {
          const n = nums(); return n.length ? n.reduce((a, b) => a + b, 0) / n.length : 0;
        }
        case 'MIN': { const n = nums(); return n.length ? Math.min(...n) : 0; }
        case 'MAX': { const n = nums(); return n.length ? Math.max(...n) : 0; }
        case 'COUNT': case 'NB': return nums().length;
        case 'COUNTA': case 'NBVAL': {
          let c = 0; args.forEach(a => a.vals.forEach(v => { if (String(v).trim() !== '') c++; })); return c;
        }
        case 'MEDIAN': case 'MEDIANE': {
          const n = nums().sort((a, b) => a - b);
          if (!n.length) return 0;
          const m = Math.floor(n.length / 2);
          return n.length % 2 ? n[m] : (n[m - 1] + n[m]) / 2;
        }
        case 'STDEV': case 'ECARTYPE': {
          const n = nums();
          if (n.length < 2) return 0;
          const mean = n.reduce((a, b) => a + b, 0) / n.length;
          return Math.sqrt(n.reduce((s, x) => s + Math.pow(x - mean, 2), 0) / (n.length - 1));
        }
        case 'ROUND': case 'ARRONDI': {
          const x = toNum(args[0]?.vals[0]), d = toNum(args[1]?.vals[0] ?? 0);
          return Number(x.toFixed(Math.max(0, Math.min(10, Math.round(d)))));
        }
        case 'ABS': return Math.abs(toNum(args[0]?.vals[0]));
        case 'SQRT': case 'RACINE': { const x = toNum(args[0]?.vals[0]); return x < 0 ? '#NUM!' : Math.sqrt(x); }
        case 'POW': case 'PUISSANCE': return Math.pow(toNum(args[0]?.vals[0]), toNum(args[1]?.vals[0]));
        case 'MOD': return toNum(args[0]?.vals[0]) % toNum(args[1]?.vals[0]);
        case 'INT': case 'ENT': return Math.floor(toNum(args[0]?.vals[0]));
        case 'PI': return Math.PI;
        case 'RAND': case 'ALEA': return Math.random();
        case 'IF': case 'SI': {
          const cond = args[0]?.vals[0];
          return cond ? (args[1]?.vals[0] ?? '') : (args[2]?.vals[0] ?? '');
        }
        case 'IFERROR': case 'SIERREUR': {
          const v = args[0]?.vals[0];
          return String(v).startsWith('#') ? (args[1]?.vals[0] ?? '') : v;
        }
        case 'AND': case 'ET': return args.every(a => a.vals.every(Boolean));
        case 'OR': case 'OU': return args.some(a => a.vals.some(Boolean));
        case 'NOT': case 'NON': return !args[0]?.vals[0];
        case 'COUNTIF': case 'NB.SI': {
          const list = args[0]?.vals || [], crit = args[1]?.vals[0] ?? '';
          return list.filter(v => matchCrit(v, crit)).length;
        }
        case 'SUMIF': case 'SOMME.SI': {
          const critRange = args[0]?.vals || [], crit = args[1]?.vals[0] ?? '', sumRange = args[2]?.vals || critRange;
          let sum = 0;
          critRange.forEach((v, i) => { if (matchCrit(v, crit)) sum += toNum(sumRange[i]); });
          return sum;
        }
        case 'VLOOKUP': case 'RECHERCHEV': {
          const lookup = args[0]?.vals[0], rangeArg = args[1], colIdx = Math.max(1, Math.round(toNum(args[2]?.vals[0] ?? 1)));
          if (!rangeArg?.isRange || !rangeArg.refs.length) return '#N/A';
          const first = parseRef(rangeArg.refs[0]), last = parseRef(rangeArg.refs[rangeArg.refs.length - 1]);
          for (let r = first.r; r <= last.r; r++) {
            const keyVal = resolveCell(idxToCol(first.c) + r, rangeArg.sheet, visited);
            if (String(keyVal).toLowerCase() === String(lookup).toLowerCase()) {
              return resolveCell(idxToCol(first.c + colIdx - 1) + r, rangeArg.sheet, visited);
            }
          }
          return '#N/A';
        }
        case 'CONCAT': case 'CONCATENER': return args.map(a => a.vals.join('')).join('');
        case 'LEN': case 'NBCAR': return String(args[0]?.vals[0] ?? '').length;
        case 'UPPER': case 'MAJUSCULE': return String(args[0]?.vals[0] ?? '').toUpperCase();
        case 'LOWER': case 'MINUSCULE': return String(args[0]?.vals[0] ?? '').toLowerCase();
        case 'TRIM': case 'SUPPRESPACE': return String(args[0]?.vals[0] ?? '').trim();
        case 'LEFT': case 'GAUCHE': return String(args[0]?.vals[0] ?? '').slice(0, toNum(args[1]?.vals[0] ?? 1));
        case 'RIGHT': case 'DROITE': { const s = String(args[0]?.vals[0] ?? ''), n = toNum(args[1]?.vals[0] ?? 1); return n <= 0 ? '' : s.slice(-n); }
        case 'TODAY': case 'AUJOURDHUI': return new Date().toLocaleDateString('fr-FR');
        case 'NOW': case 'MAINTENANT': return new Date().toLocaleString('fr-FR');
        default: return '#NAME?';
      }
    }

    try {
      const res = parseCompare();
      if (typeof res === 'number') {
        if (!isFinite(res)) return '#ERR';
        return Number.isInteger(res) ? res : Number(res.toFixed(4));
      }
      return res;
    } catch {
      return '#ERR';
    }
  }

  function resolveCell(ref, sheet, visited = new Set()) {
    const raw = sheet.cells[ref];
    if (raw === undefined || raw === null || raw === '') return '';
    if (!String(raw).startsWith('=')) return raw;
    const key = `${sheet.name}!${ref}`;
    if (visited.has(key)) return '#CYCLE';
    const nextVisited = new Set(visited);
    nextVisited.add(key);
    return evalFormula(String(raw).slice(1), sheet, nextVisited);
  }

  // --- Undo / Redo Snapshot per Workbook ---
  function pushUndo() {
    if (!activeWorkbook) return;
    undoHist.push(JSON.stringify(activeWorkbook.sheets));
    if (undoHist.length > 40) undoHist.shift();
    redoHist = [];
  }

  function undo() {
    if (undoHist.length <= 1) return;
    redoHist.push(undoHist.pop());
    activeWorkbook.sheets = JSON.parse(undoHist[undoHist.length - 1]);
    host.save();
    renderAll();
    host.playSound('tap');
  }

  function redo() {
    if (!redoHist.length) return;
    const next = redoHist.pop();
    undoHist.push(next);
    activeWorkbook.sheets = JSON.parse(next);
    host.save();
    renderAll();
    host.playSound('tap');
  }

  // --- Rendering Grid, Tabs & Live Statusbar ---
  function renderAll() {
    if (!activeWorkbook) return;
    const sh = ensureWorkbook(activeWorkbook);
    renderTabs();
    renderGrid(sh);
    updateSelectionStats(sh);
  }

  function renderTabs() {
    const bar = document.getElementById('sheetTabsBar');
    if (!bar) return;
    bar.innerHTML = '';
    activeWorkbook.sheets.forEach((sh, i) => {
      const btn = document.createElement('button');
      btn.className = 'sheet-tab tactile' + (i === activeSheetIdx ? ' active' : '');
      btn.textContent = sh.name;
      btn.addEventListener('click', () => { activeSheetIdx = i; anchorCell = 'A1'; endCell = 'A1'; renderAll(); });
      btn.addEventListener('dblclick', () => {
        btn.contentEditable = 'true';
        btn.focus();
        const finishRename = () => {
          btn.contentEditable = 'false';
          const val = btn.textContent.trim();
          if (val && val !== sh.name) {
            sh.name = val;
            host.save();
            renderAll();
          } else {
            btn.textContent = sh.name;
          }
        };
        btn.addEventListener('blur', finishRename, { once: true });
        btn.addEventListener('keydown', (ev) => {
          if (ev.key === 'Enter') { ev.preventDefault(); btn.blur(); }
        });
      });
      bar.appendChild(btn);
    });
    const addBtn = document.createElement('button');
    addBtn.className = 'sheet-tab tactile';
    addBtn.textContent = '+ Feuille';
    addBtn.addEventListener('click', () => {
      pushUndo();
      activeWorkbook.sheets.push({ name: `Feuille ${activeWorkbook.sheets.length + 1}`, cells: {}, styles: {}, images: {}, cols: 16, rows: 35, frozenRow: false, condRules: [] });
      activeSheetIdx = activeWorkbook.sheets.length - 1;
      host.save();
      renderAll();
    });
    bar.appendChild(addBtn);
    requestAnimationFrame(() => window.OsmiumLiquid?.syncAllPills?.());
  }

  function computeConditionalStyle(ref, val, sh) {
    if (!sh.condRules || !sh.condRules.length) return '';
    let css = '';
    const num = parseFloat(val);
    sh.condRules.forEach(rule => {
      if (!rule.refs.includes(ref) || isNaN(num)) return;
      if (rule.type === 'databars') {
        const pct = Math.max(4, Math.min(100, ((num - rule.min) / (rule.max - rule.min || 1)) * 100));
        css += `background: linear-gradient(90deg, rgba(78,147,237,0.34) ${pct}%, transparent ${pct}%);`;
      } else if (rule.type === 'heat') {
        const ratio = Math.max(0, Math.min(1, (num - rule.min) / (rule.max - rule.min || 1)));
        const hue = Math.round(ratio * 120); // 0 red -> 120 green
        css += `background: hsla(${hue}, 70%, 42%, 0.25);`;
      } else if (rule.type === 'gt' && num > rule.val) {
        css += `background: rgba(74, 222, 128, 0.22); color: #4ade80;`;
      }
    });
    return css;
  }

  function renderGrid(sh) {
    const table = document.getElementById('sheetTable');
    const cols = sh.cols || 16, rows = sh.rows || 35;
    const selectedSet = new Set(getSelectedRefs());
    const activeCol = parseRef(anchorCell)?.c ?? 0;
    const filterQ = (document.getElementById('sheetFilterInput')?.value || '').trim().toLowerCase();

    let html = '<thead><tr><th class="sheet-row-hdr"></th>';
    for (let c = 0; c < cols; c++) {
      html += `<th class="${c === activeCol ? 'col-active' : ''}">${idxToCol(c)}</th>`;
    }
    html += '</tr></thead><tbody>';

    for (let r = 1; r <= rows; r++) {
      const frozenCls = (sh.frozenRow && r === 1) ? 'frozen-row' : '';
      let rowMatches = !filterQ || r === 1;
      let rowCellsHtml = '';

      for (let c = 0; c < cols; c++) {
        const ref = idxToCol(c) + r;
        const st = sh.styles?.[ref] || {};
        const cls = [
          selectedSet.has(ref) ? 'in-range' : '',
          ref === anchorCell ? 'selected' : '',
          st.bold ? 'cell-bold' : '',
          st.italic ? 'cell-italic' : '',
          st.underline ? 'cell-underline' : '',
          st.align ? `align-${st.align}` : ''
        ].filter(Boolean).join(' ');

        if (sh.images?.[ref]) {
          rowCellsHtml += `<td data-ref="${ref}" class="${cls}"><img class="sheet-cell-img" src="${sh.images[ref]}" alt="" /></td>`;
        } else {
          let val = resolveCell(ref, sh);
          let disp = val;
          if (disp !== '' && !isNaN(Number(disp)) && typeof disp !== 'boolean') {
            if (st.fmt === 'euro') disp = `${Number(disp).toFixed(2)} €`;
            else if (st.fmt === 'pct') disp = `${(Number(disp) * 100).toFixed(1)} %`;
            else if (st.fmt === 'dec') disp = Number(disp).toFixed(2);
          }
          if (filterQ && String(disp).toLowerCase().includes(filterQ)) rowMatches = true;
          let inlineStyle = '';
          if (st.color) inlineStyle += `color:${st.color};`;
          if (st.bg) inlineStyle += `background:${st.bg};`;
          inlineStyle += computeConditionalStyle(ref, val, sh);
          rowCellsHtml += `<td data-ref="${ref}" contenteditable="${!isReadOnly}" class="${cls}" style="${inlineStyle}">${host.escapeHtml(disp)}</td>`;
        }
      }
      html += `<tr class="${frozenCls}${rowMatches ? '' : ' filtered-out'}"><td class="sheet-row-hdr">${r}</td>${rowCellsHtml}</tr>`;
    }
    html += '</tbody>';
    table.innerHTML = html;
  }

  function updateSelectionStats(sh) {
    const refs = getSelectedRefs();
    document.getElementById('cellRefBadge').textContent = refs.length > 1 ? `${anchorCell}:${endCell}` : anchorCell;
    document.getElementById('formulaInput').value = sh.cells[anchorCell] || '';

    const nums = [];
    refs.forEach(r => {
      const v = resolveCell(r, sh);
      const n = parseFloat(v);
      if (v !== '' && !isNaN(n)) nums.push(n);
    });

    const statsEl = document.getElementById('sheetStatsBar');
    if (refs.length <= 1 || !nums.length) {
      statsEl.textContent = `${refs.length} cellule${refs.length > 1 ? 's' : ''} • ${sh.name}`;
      return;
    }
    const sum = nums.reduce((a, b) => a + b, 0);
    const avg = sum / nums.length;
    statsEl.innerHTML = `<span>Nb: <strong>${nums.length}</strong></span><span>Somme: <strong>${Number(sum.toFixed(2))}</strong></span><span>Moy: <strong>${Number(avg.toFixed(2))}</strong></span><span>Min: <strong>${Math.min(...nums)}</strong></span><span>Max: <strong>${Math.max(...nums)}</strong></span>`;
  }

  function applyStyleToRange(updater) {
    const sh = ensureWorkbook(activeWorkbook);
    pushUndo();
    getSelectedRefs().forEach(ref => {
      if (!sh.styles) sh.styles = {};
      if (!sh.styles[ref]) sh.styles[ref] = {};
      updater(sh.styles[ref]);
    });
    host.save();
    renderAll();
  }

  // --- SVG Interactive Chart Builder ---
  function renderChart() {
    const sh = ensureWorkbook(activeWorkbook);
    const refs = getSelectedRefs();
    const a = parseRef(anchorCell), b = parseRef(endCell);
    const labels = [], values = [];
    if (a && b) {
      const cStart = Math.min(a.c, b.c), cEnd = Math.max(a.c, b.c);
      const rStart = Math.min(a.r, b.r), rEnd = Math.max(a.r, b.r);
      for (let r = rStart; r <= rEnd; r++) {
        const lbl = cStart < cEnd ? String(resolveCell(idxToCol(cStart) + r, sh) || r) : `${idxToCol(cStart)}${r}`;
        const val = parseFloat(resolveCell(idxToCol(cEnd) + r, sh));
        if (!isNaN(val)) { labels.push(lbl); values.push(val); }
      }
    }
    const box = document.getElementById('chartContainer');
    document.getElementById('chartRangeLabel').textContent = `${anchorCell}:${endCell}`;
    if (!values.length) {
      box.innerHTML = '<div style="color:var(--text-secondary);font-size:13px">Sélectionnez une plage contenant des nombres (ex: A1:B5)</div>';
      return;
    }
    const W = 520, H = 230, pad = 32, maxV = Math.max(...values, 1);
    const colors = ['#4e93ed', '#4ade80', '#38bdf8', '#facc15', '#d97757', '#c084fc'];

    if (currentChartType === 'bar') {
      const bw = Math.max(14, (W - pad * 2) / values.length - 10);
      const bars = values.map((v, i) => {
        const bh = Math.max(4, (v / maxV) * (H - pad * 2));
        const x = pad + i * ((W - pad * 2) / values.length) + 5;
        const y = H - pad - bh;
        return `<rect x="${x}" y="${y}" width="${bw}" height="${bh}" rx="6" fill="${colors[i % colors.length]}" />
                <text x="${x + bw / 2}" y="${H - 12}" text-anchor="middle" fill="#a19f98" font-size="10">${host.escapeHtml(labels[i].slice(0, 8))}</text>
                <text x="${x + bw / 2}" y="${y - 5}" text-anchor="middle" fill="#f2f0eb" font-size="10">${v}</text>`;
      }).join('');
      box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${bars}</svg>`;
    } else if (currentChartType === 'line') {
      const pts = values.map((v, i) => {
        const x = pad + (values.length === 1 ? (W - pad * 2) / 2 : i * ((W - pad * 2) / (values.length - 1)));
        const y = H - pad - (v / maxV) * (H - pad * 2);
        return { x, y, v, l: labels[i] };
      });
      const poly = pts.map(p => `${p.x},${p.y}`).join(' ');
      const dots = pts.map(p => `<circle cx="${p.x}" cy="${p.y}" r="4.5" fill="#4e93ed" stroke="#f2f0eb" stroke-width="1.5" /><text x="${p.x}" y="${p.y - 8}" text-anchor="middle" fill="#f2f0eb" font-size="10">${p.v}</text>`).join('');
      box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}"><polyline fill="none" stroke="#4e93ed" stroke-width="2.5" points="${poly}" />${dots}</svg>`;
    } else {
      const total = values.reduce((a, b) => a + Math.max(0, b), 0) || 1;
      let startAng = -Math.PI / 2;
      const cx = W / 2 - 70, cy = H / 2, rad = 82;
      const slices = values.map((v, i) => {
        const ang = (Math.max(0, v) / total) * Math.PI * 2;
        const x1 = cx + rad * Math.cos(startAng), y1 = cy + rad * Math.sin(startAng);
        const x2 = cx + rad * Math.cos(startAng + ang), y2 = cy + rad * Math.sin(startAng + ang);
        const large = ang > Math.PI ? 1 : 0;
        const d = `M ${cx} ${cy} L ${x1} ${y1} A ${rad} ${rad} 0 ${large} 1 ${x2} ${y2} Z`;
        startAng += ang;
        return `<path d="${d}" fill="${colors[i % colors.length]}" stroke="#141413" stroke-width="2" />`;
      }).join('');
      const legend = labels.slice(0, 6).map((l, i) => `<rect x="${W - 170}" y="${34 + i * 24}" width="10" height="10" rx="3" fill="${colors[i % colors.length]}" /><text x="${W - 154}" y="${43 + i * 24}" fill="#f2f0eb" font-size="11">${host.escapeHtml(l.slice(0, 12))} (${values[i]})</text>`).join('');
      box.innerHTML = `<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">${slices}<circle cx="${cx}" cy="${cy}" r="42" fill="#141413" />${legend}</svg>`;
    }
  }

  // --- Init & Event Wiring ---
  function init(callbacks) {
    host = callbacks;
    const table = document.getElementById('sheetTable');
    const formulaInput = document.getElementById('formulaInput');
    const suggestBox = document.getElementById('formulaSuggest');

    function isNearEdgeOfSelected(e, td) {
      if (!td.classList.contains('in-range')) return false;
      if (e.altKey) return true;
      const r = td.getBoundingClientRect();
      return (e.clientX - r.left <= 5) || (r.right - e.clientX <= 5) || (e.clientY - r.top <= 5) || (r.bottom - e.clientY <= 5);
    }

    function highlightSelection() {
      const selSet = new Set(getSelectedRefs());
      table.querySelectorAll('td[data-ref]').forEach(el => {
        el.classList.toggle('in-range', selSet.has(el.dataset.ref));
        el.classList.toggle('selected', el.dataset.ref === anchorCell);
      });
    }

    function highlightMovePreview() {
      table.querySelectorAll('td.move-target').forEach(el => el.classList.remove('move-target'));
      const orig = parseRef(moveOriginRef), targ = parseRef(moveTargetRef);
      if (!orig || !targ) return;
      const dc = targ.c - orig.c, dr = targ.r - orig.r;
      const sh = ensureWorkbook(activeWorkbook);
      getSelectedRefs().forEach(r => {
        const p = parseRef(r);
        if (!p) return;
        const nc = p.c + dc, nr = p.r + dr;
        if (nc >= 0 && nc < (sh.cols || 16) && nr >= 1 && nr <= (sh.rows || 35)) {
          table.querySelector(`td[data-ref="${idxToCol(nc) + nr}"]`)?.classList.add('move-target');
        }
      });
    }

    table.addEventListener('mousemove', (e) => {
      const td = e.target.closest('td[data-ref]');
      if (!td) return;
      td.style.cursor = (!isReadOnly && isNearEdgeOfSelected(e, td)) ? 'grab' : 'cell';
    });

    // Drag range selection OR Drag-Move selected range
    table.addEventListener('mousedown', (e) => {
      if (e.button !== 0) return;
      const td = e.target.closest('td[data-ref]');
      if (!td) return;
      if (!isReadOnly && isNearEdgeOfSelected(e, td)) {
        e.preventDefault();
        isMovingRange = true;
        moveOriginRef = td.dataset.ref;
        moveTargetRef = td.dataset.ref;
        highlightMovePreview();
        return;
      }
      isDragging = true;
      if (e.shiftKey) endCell = td.dataset.ref;
      else { anchorCell = td.dataset.ref; endCell = td.dataset.ref; }
      const sh = ensureWorkbook(activeWorkbook);
      updateSelectionStats(sh);
      highlightSelection();
    });

    table.addEventListener('mouseover', (e) => {
      const td = e.target.closest('td[data-ref]');
      if (!td) return;
      if (isMovingRange) {
        if (td.dataset.ref !== moveTargetRef) {
          moveTargetRef = td.dataset.ref;
          highlightMovePreview();
        }
        return;
      }
      if (!isDragging || td.dataset.ref === endCell) return;
      endCell = td.dataset.ref;
      const sh = ensureWorkbook(activeWorkbook);
      updateSelectionStats(sh);
      highlightSelection();
    });

    document.addEventListener('mouseup', () => {
      if (isMovingRange) {
        isMovingRange = false;
        table.querySelectorAll('td.move-target').forEach(el => el.classList.remove('move-target'));
        const orig = parseRef(moveOriginRef), targ = parseRef(moveTargetRef);
        const sh = activeWorkbook ? ensureWorkbook(activeWorkbook) : null;
        if (orig && targ && sh && (orig.c !== targ.c || orig.r !== targ.r)) {
          const dc = targ.c - orig.c, dr = targ.r - orig.r;
          const oldRefs = getSelectedRefs();
          const buf = oldRefs.map(r => ({
            p: parseRef(r),
            val: sh.cells[r],
            st: sh.styles?.[r],
            img: sh.images?.[r]
          }));
          pushUndo();
          oldRefs.forEach(r => {
            delete sh.cells[r];
            if (sh.styles) delete sh.styles[r];
            if (sh.images) delete sh.images[r];
          });
          buf.forEach(item => {
            if (!item.p) return;
            const nc = item.p.c + dc, nr = item.p.r + dr;
            if (nc < 0 || nc >= (sh.cols || 16) || nr < 1 || nr > (sh.rows || 35)) return;
            const nRef = idxToCol(nc) + nr;
            if (item.val !== undefined) sh.cells[nRef] = item.val;
            if (item.st) { if (!sh.styles) sh.styles = {}; sh.styles[nRef] = item.st; }
            if (item.img) { if (!sh.images) sh.images = {}; sh.images[nRef] = item.img; }
          });
          const a = parseRef(anchorCell), b = parseRef(endCell);
          if (a && b) {
            anchorCell = idxToCol(Math.max(0, a.c + dc)) + Math.max(1, a.r + dr);
            endCell = idxToCol(Math.max(0, b.c + dc)) + Math.max(1, b.r + dr);
          }
          activeWorkbook.updatedAt = Date.now();
          host.save();
          renderAll();
          host.playSound('script');
          host.showToast('Sélection déplacée');
        }
      }
      isDragging = false;
    });

    table.addEventListener('focusin', (e) => {
      const td = e.target.closest('td[data-ref]');
      if (!td) return;
      const sh = ensureWorkbook(activeWorkbook);
      if (sh.cells[td.dataset.ref]?.startsWith('=')) td.textContent = sh.cells[td.dataset.ref];
    });

    table.addEventListener('focusout', (e) => {
      const td = e.target.closest('td[data-ref]');
      if (!td || !activeWorkbook) return;
      const sh = ensureWorkbook(activeWorkbook);
      if (sh.images?.[td.dataset.ref]) return;
      const val = td.textContent.trim();
      const prev = sh.cells[td.dataset.ref] || '';
      if (val === prev) { renderGrid(sh); return; }
      pushUndo();
      if (val === '') delete sh.cells[td.dataset.ref];
      else sh.cells[td.dataset.ref] = val;
      activeWorkbook.updatedAt = Date.now();
      host.save();
      renderAll();
    });

    // Keyboard navigation + Shift+Arrow range selection inside Sheet
    table.addEventListener('keydown', (e) => {
      const td = e.target.closest('td[data-ref]');
      if (!td) return;
      const sh = ensureWorkbook(activeWorkbook);
      const pos = parseRef(td.dataset.ref);
      if (!pos) return;

      if (e.shiftKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        const ep = parseRef(endCell) || pos;
        let er = ep.r, ec = ep.c;
        if (e.key === 'ArrowUp') er = Math.max(1, ep.r - 1);
        if (e.key === 'ArrowDown') er = Math.min(sh.rows || 35, ep.r + 1);
        if (e.key === 'ArrowLeft') ec = Math.max(0, ep.c - 1);
        if (e.key === 'ArrowRight') ec = Math.min((sh.cols || 16) - 1, ep.c + 1);
        endCell = idxToCol(ec) + er;
        updateSelectionStats(sh);
        highlightSelection();
        return;
      }

      let nr = pos.r, nc = pos.c;
      if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); nr = Math.min(sh.rows || 35, pos.r + 1); }
      else if (e.key === 'Tab') { e.preventDefault(); nc = Math.min((sh.cols || 16) - 1, Math.max(0, pos.c + (e.shiftKey ? -1 : 1))); }
      else if (e.key === 'ArrowDown' && e.altKey) { nr = Math.min(sh.rows || 35, pos.r + 1); }
      else if (e.ctrlKey && e.key.toLowerCase() === 'd' && !isReadOnly) {
        e.preventDefault();
        const refs = getSelectedRefs();
        const first = sh.cells[anchorCell] || '';
        pushUndo();
        refs.forEach(r => { sh.cells[r] = first; });
        host.save();
        renderAll();
        return;
      } else return;

      td.blur();
      const nextRef = idxToCol(nc) + nr;
      anchorCell = nextRef; endCell = nextRef;
      const nextTd = table.querySelector(`td[data-ref="${nextRef}"]`);
      nextTd?.focus();
    });

    // Formula Bar + Autocomplete
    formulaInput.addEventListener('input', () => {
      const v = formulaInput.value;
      if (v.startsWith('=')) {
        const term = v.slice(1).split(/[^A-Za-z.]/).pop().toUpperCase();
        const matches = FORMULA_DOCS.filter(([sig]) => !term || sig.startsWith(term)).slice(0, 7);
        if (matches.length) {
          suggestBox.innerHTML = matches.map(([sig, desc]) =>
            `<button class="f-sug-item" data-fn="${sig.split('(')[0]}("><span><strong>${sig}</strong></span><span style="color:var(--text-secondary)">${desc}</span></button>`
          ).join('');
          suggestBox.classList.add('open');
          return;
        }
      }
      suggestBox.classList.remove('open');
    });

    suggestBox.addEventListener('click', (e) => {
      const btn = e.target.closest('.f-sug-item');
      if (!btn) return;
      formulaInput.value = '=' + btn.dataset.fn;
      suggestBox.classList.remove('open');
      formulaInput.focus();
    });

    formulaInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        suggestBox.classList.remove('open');
        const sh = ensureWorkbook(activeWorkbook);
        pushUndo();
        if (formulaInput.value.trim() === '') delete sh.cells[anchorCell];
        else sh.cells[anchorCell] = formulaInput.value;
        activeWorkbook.updatedAt = Date.now();
        host.save();
        renderAll();
        host.playSound('script');
      }
    });

    // Toolbar controls
    document.getElementById('btnSheetUndo').addEventListener('click', undo);
    document.getElementById('btnSheetRedo').addEventListener('click', redo);
    document.getElementById('btnSheetBold').addEventListener('click', () => applyStyleToRange(s => { s.bold = !s.bold; }));
    document.getElementById('btnSheetItalic').addEventListener('click', () => applyStyleToRange(s => { s.italic = !s.italic; }));
    document.getElementById('btnSheetUnderline').addEventListener('click', () => applyStyleToRange(s => { s.underline = !s.underline; }));
    document.getElementById('btnSheetAlignL').addEventListener('click', () => applyStyleToRange(s => { s.align = 'left'; }));
    document.getElementById('btnSheetAlignC').addEventListener('click', () => applyStyleToRange(s => { s.align = 'center'; }));
    document.getElementById('btnSheetAlignR').addEventListener('click', () => applyStyleToRange(s => { s.align = 'right'; }));
    document.getElementById('sheetTextColor').addEventListener('input', (e) => applyStyleToRange(s => { s.color = e.target.value; }));
    document.getElementById('sheetBgColor').addEventListener('input', (e) => applyStyleToRange(s => { s.bg = e.target.value; }));
    document.getElementById('btnSheetEuro').addEventListener('click', () => applyStyleToRange(s => { s.fmt = s.fmt === 'euro' ? '' : 'euro'; }));
    document.getElementById('btnSheetPercent').addEventListener('click', () => applyStyleToRange(s => { s.fmt = s.fmt === 'pct' ? '' : 'pct'; }));
    document.getElementById('btnSheetDec').addEventListener('click', () => applyStyleToRange(s => { s.fmt = s.fmt === 'dec' ? '' : 'dec'; }));

    document.getElementById('btnSheetAutoSum').addEventListener('click', () => {
      const sh = ensureWorkbook(activeWorkbook);
      const p = parseRef(anchorCell);
      if (!p || p.r <= 1) return;
      pushUndo();
      sh.cells[anchorCell] = `=SUM(${idxToCol(p.c)}1:${idxToCol(p.c)}${p.r - 1})`;
      host.save(); renderAll(); host.playSound('script');
    });

    const sortCol = (asc) => {
      const sh = ensureWorkbook(activeWorkbook);
      const c = idxToCol(parseRef(anchorCell)?.c ?? 0), rows = sh.rows || 35;
      pushUndo();
      const vals = [];
      for (let r = 2; r <= rows; r++) if (sh.cells[c + r] !== undefined) vals.push(sh.cells[c + r]);
      vals.sort((a, b) => asc ? String(a).localeCompare(String(b), 'fr', { numeric: true }) : String(b).localeCompare(String(a), 'fr', { numeric: true }));
      for (let r = 2; r <= rows; r++) delete sh.cells[c + r];
      vals.forEach((v, i) => { sh.cells[c + (i + 2)] = v; });
      host.save(); renderAll();
      host.showToast(`Colonne ${c} triée (${asc ? 'A→Z' : 'Z→A'})`);
    };
    document.getElementById('btnSheetSort').addEventListener('click', () => sortCol(true));
    document.getElementById('btnSheetSortDesc').addEventListener('click', () => sortCol(false));
    document.getElementById('btnSheetImg').addEventListener('click', () => host.triggerImagePicker('sheet'));
    document.getElementById('btnSheetAddRow').addEventListener('click', () => {
      const sh = ensureWorkbook(activeWorkbook);
      sh.rows = (sh.rows || 35) + 10;
      host.save(); renderAll();
    });
    document.getElementById('btnSheetAddCol').addEventListener('click', () => {
      const sh = ensureWorkbook(activeWorkbook);
      sh.cols = Math.min(52, (sh.cols || 16) + 2);
      host.save(); renderAll();
    });
    document.getElementById('btnSheetFreeze').addEventListener('click', () => {
      const sh = ensureWorkbook(activeWorkbook);
      sh.frozenRow = !sh.frozenRow;
      host.save(); renderAll();
      host.showToast(sh.frozenRow ? 'Ligne 1 figée' : 'Ligne 1 libérée');
    });
    document.getElementById('sheetFilterInput').addEventListener('input', () => renderGrid(ensureWorkbook(activeWorkbook)));

    // Chart Modal
    const chartModal = document.getElementById('chartModal');
    document.getElementById('btnSheetChart').addEventListener('click', () => { renderChart(); chartModal.classList.add('open'); });
    document.getElementById('btnChartClose').addEventListener('click', () => chartModal.classList.remove('open'));
    document.querySelectorAll('#chartTypeBar .seg-btn').forEach(b => {
      b.addEventListener('click', () => {
        document.querySelectorAll('#chartTypeBar .seg-btn').forEach(x => x.classList.remove('active'));
        b.classList.add('active');
        currentChartType = b.dataset.ctype;
        renderChart();
      });
    });

    // Conditional Formatting Modal
    const condModal = document.getElementById('condModal');
    document.getElementById('btnSheetCond').addEventListener('click', () => condModal.classList.add('open'));
    document.getElementById('btnCondClose').addEventListener('click', () => condModal.classList.remove('open'));
    const addCond = (type, extra = {}) => {
      const sh = ensureWorkbook(activeWorkbook);
      const refs = getSelectedRefs();
      const nums = refs.map(r => parseFloat(resolveCell(r, sh))).filter(n => !isNaN(n));
      pushUndo();
      if (!sh.condRules) sh.condRules = [];
      sh.condRules.push({ type, refs, min: nums.length ? Math.min(...nums) : 0, max: nums.length ? Math.max(...nums) : 100, ...extra });
      condModal.classList.remove('open');
      host.save(); renderAll();
    };
    document.getElementById('condDataBars').addEventListener('click', () => addCond('databars'));
    document.getElementById('condHeatScale').addEventListener('click', () => addCond('heat'));
    document.getElementById('condGreater').addEventListener('click', () => addCond('gt', { val: parseFloat(document.getElementById('condThreshold').value) || 0 }));
    document.getElementById('condClear').addEventListener('click', () => {
      const sh = ensureWorkbook(activeWorkbook);
      pushUndo(); sh.condRules = []; condModal.classList.remove('open'); host.save(); renderAll();
    });

    // Exports (PDF, CSV, Native Excel .xlsx)
    document.getElementById('btnSheetPdf').addEventListener('click', () => host.postNative({ action: 'exportPdf', name: document.getElementById('sheetTitle').value }));
    document.getElementById('btnSheetCsv').addEventListener('click', () => {
      const sh = ensureWorkbook(activeWorkbook);
      const rows = sh.rows || 35, cols = sh.cols || 16;
      let csv = '';
      for (let r = 1; r <= rows; r++) {
        const row = [];
        for (let c = 0; c < cols; c++) row.push(`"${String(resolveCell(idxToCol(c) + r, sh)).replace(/"/g, '""')}"`);
        csv += row.join(',') + '\n';
      }
      host.postNative({ action: 'saveFile', name: document.getElementById('sheetTitle').value, content: csv, ext: '.csv' });
    });
    document.getElementById('btnSheetXlsx').addEventListener('click', () => {
      const payload = activeWorkbook.sheets.map(sh => {
        const evals = {};
        Object.keys(sh.cells || {}).forEach(k => { evals[k] = String(resolveCell(k, sh)); });
        return { name: sh.name, cells: sh.cells || {}, evals };
      });
      host.postNative({ action: 'exportXlsx', name: document.getElementById('sheetTitle').value, sheets: payload });
    });
  }

  function open(item) {
    activeWorkbook = item;
    activeSheetIdx = 0;
    anchorCell = 'A1'; endCell = 'A1';
    ensureWorkbook(item);
    undoHist = [JSON.stringify(item.sheets)];
    redoHist = [];
    document.getElementById('sheetTitle').value = item.title;
    renderAll();
  }

  function setImage(cellRef, dataUrl) {
    const sh = ensureWorkbook(activeWorkbook);
    const ref = cellRef || anchorCell;
    pushUndo();
    if (!sh.images) sh.images = {};
    sh.images[ref] = dataUrl;
    delete sh.cells[ref];
    host.save(); renderAll();
  }

  function contextActions(ref) {
    const sh = ensureWorkbook(activeWorkbook);
    anchorCell = ref; endCell = ref;
    return [
      { label: `Copier ${ref}`, kbd: 'Ctrl+C', run: () => { navigator.clipboard?.writeText(String(resolveCell(ref, sh))); host.showToast('Cellule copiée'); } },
      { label: 'Coller', kbd: 'Ctrl+V', run: async () => { const t = await navigator.clipboard.readText(); pushUndo(); sh.cells[ref] = t; host.save(); renderAll(); } },
      '---',
      { label: 'Gras / Normal', run: () => applyStyleToRange(s => { s.bold = !s.bold; }) },
      { label: 'Insérer =SUM auto', run: () => document.getElementById('btnSheetAutoSum').click() },
      { label: 'Graphique de la sélection', run: () => { renderChart(); document.getElementById('chartModal').classList.add('open'); } },
      { label: 'Insérer image ici', run: () => host.triggerImagePicker('sheet') },
      '---',
      { label: 'Effacer sélection', danger: true, run: () => { pushUndo(); getSelectedRefs().forEach(r => { delete sh.cells[r]; if (sh.images) delete sh.images[r]; }); host.save(); renderAll(); } }
    ];
  }

  function setReadOnly(ro) {
    isReadOnly = !!ro;
    const fi = document.getElementById('formulaInput');
    if (fi) fi.readOnly = isReadOnly;
    if (activeWorkbook) renderAll();
  }

  window.OsmiumSheet = { init, open, setImage, contextActions, undo, redo, setReadOnly, getAnchor: () => anchorCell };
})();
