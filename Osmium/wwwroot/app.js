(() => {
  if (typeof location !== 'undefined' && location.search.includes('migrate=1')) {
    try {
      window.chrome?.webview?.postMessage({
        action: 'legacyStoreExtracted',
        store: localStorage.getItem('clydesuite_store_v2') || '',
        sound: localStorage.getItem('clydesuite_sound_v1') || '',
        keySound: localStorage.getItem('clydesuite_keysound_v1') || ''
      });
    } catch {}
    return;
  }

  const STORE_KEY = 'osmium_store_v1';
  const FOLDERS_KEY = 'osmium_folders_v1';
  const SOUND_KEY = 'osmium_sound_v1';
  const KEY_SOUND_KEY = 'osmium_keysound_v1';
  const AUTO_SCRIPT_KEY = 'osmium_autoscript_v1';
  const PAPER_KEY = 'osmium_paper_v1';
  const UI_THEME_KEY = 'osmium_ui_theme_v1';
  const OUTLINE_KEY = 'osmium_outline_v1';
  const WORD_GOAL_KEY = 'osmium_word_goal_v1';
  const TYPEWRITER_KEY = 'osmium_focus_mode_v1';
  const FOLDER_COLORS = ['#3b76f6', '#7c5cff', '#14b8a6', '#30d158', '#f59e0b', '#ec4899'];
  let items = [];
  let folders = [];
  let activeId = null;
  let activeFolderId = null;
  let hubFilter = 'all';
  let saveTimer = null;
  let toastTimer = null;
  let soundEnabled = localStorage.getItem(SOUND_KEY) !== 'off';
  let keySoundEnabled = localStorage.getItem(KEY_SOUND_KEY) === 'on';
  let autoScriptEnabled = localStorage.getItem(AUTO_SCRIPT_KEY) !== 'off';
  let paperLightEnabled = localStorage.getItem(PAPER_KEY) !== 'dark';
  let uiLightTheme = localStorage.getItem(UI_THEME_KEY) !== 'dark';
  let writeOutlineOpen = localStorage.getItem(OUTLINE_KEY) === 'on';
  let writeWordGoal = Math.max(50, parseInt(localStorage.getItem(WORD_GOAL_KEY) || '500', 10) || 500);
  let writeTypewriterFocus = localStorage.getItem(TYPEWRITER_KEY) === 'on';
  document.body.classList.toggle('paper-light', paperLightEnabled);
  document.body.classList.toggle('ui-light', uiLightTheme);
  let audioCtx = null;
  let lockMode = null;
  let pendingDecryptPath = null;
  let pendingRenameId = null;
  let folderModalMode = 'create';
  let editingFolderId = null;
  let selectedFolderColor = FOLDER_COLORS[0];
  let pendingMoveDocId = null;
  let assignNewFolderToDocId = null;
  let draggedDocId = null;
  let selectedWriteImg = null;
  let imgPickerTarget = 'write';
  let activeTable = null;
  let activeTableCell = null;

  function closeOverlay(el) {
    if (!el) return;
    if (window.OsmiumLiquid?.closeAnimated) window.OsmiumLiquid.closeAnimated(el);
    else el.classList.remove('open');
  }

  // --- Optical Liquid Boot Splash Screen Hide ---
  const splashScreen = document.getElementById('splashScreen');
  window.addEventListener('load', () => {
    requestAnimationFrame(() => window.OsmiumLiquid?.syncAllPills?.());
    document.fonts?.ready?.then(() => window.OsmiumLiquid?.syncAllPills?.());
    setTimeout(() => {
      if (splashScreen) splashScreen.classList.add('hide');
      window.OsmiumLiquid?.syncAllPills?.();
      window.OsmiumLiquid?.staggerChildren?.(document.querySelector('.app-cards-grid'), '.app-card', 4);
      window.OsmiumLiquid?.staggerChildren?.(document.getElementById('hubFoldersGrid'), '.folder-card', 10);
      window.OsmiumLiquid?.staggerChildren?.(document.getElementById('hubFilesGrid'), '.file-card', 14);
    }, 1050);
  });

  // --- Native WebView2 Bridge ---
  function postNative(payload) {
    if (window.chrome && window.chrome.webview) {
      window.chrome.webview.postMessage(payload);
    }
  }
  postNative({ action: 'setWindowTheme', theme: uiLightTheme ? 'light' : 'dark' });

  if (window.chrome && window.chrome.webview) {
    window.chrome.webview.addEventListener('message', (e) => {
      const msg = e.data;
      if (!msg || !msg.action) return;
      if (msg.action === 'applyLegacyMigration') {
        try {
          if (msg.sound && !localStorage.getItem(SOUND_KEY)) localStorage.setItem(SOUND_KEY, msg.sound);
          if (msg.keySound && !localStorage.getItem(KEY_SOUND_KEY)) localStorage.setItem(KEY_SOUND_KEY, msg.keySound);
          if (msg.store && !localStorage.getItem('osmium_migrated_v1')) {
            localStorage.setItem(STORE_KEY, msg.store);
            localStorage.setItem('osmium_migrated_v1', '1');
            items = [];
            loadStore();
          }
          soundEnabled = localStorage.getItem(SOUND_KEY) !== 'off';
          keySoundEnabled = localStorage.getItem(KEY_SOUND_KEY) === 'on';
          syncSettingsUi();
          renderHub();
          if (msg.store) showToast('Documents migrés dans Osmium');
        } catch {}
      } else if (msg.action === 'ramStats') {
        document.getElementById('ramValue').textContent = `${msg.privateMb} Mo`;
      } else if (msg.action === 'fileOpened') {
        importOpenedFile(msg);
      } else if (msg.action === 'xlsxOpened') {
        importOpenedXlsx(msg);
      } else if (msg.action === 'promptDecrypt') {
        openLockModal('decrypt', msg.path, `Déverrouiller « ${msg.name} »`);
      } else if (msg.action === 'fileSaved') {
        playSound('save');
        const savedPath = String(msg.path || '');
        const lowerPath = savedPath.toLowerCase();
        if ((lowerPath.endsWith('.osmium') || lowerPath.endsWith('.clyde')) && typeof items !== 'undefined') {
          const targetItem = (msg.docId ? items.find(i => i.id === msg.docId) : null) || items.find(i => i.id === activeId);
          if (targetItem) {
            targetItem.filePath = savedPath;
            if (typeof saveStore === 'function') saveStore();
          }
          const pill = document.getElementById('writeSavePill');
          if (pill) pill.textContent = 'Enregistré';
        }
        const baseName = savedPath ? savedPath.split(/[\\/]/).pop() : '';
        if (msg.encrypted) showToast('Document chiffré AES-256 enregistré');
        else if (msg.quick && baseName) showToast(`Enregistré (${baseName})`);
        else if (baseName) showToast(`Enregistré sous « ${baseName} »`);
        else showToast('Fichier exporté');
      } else if (msg.action === 'pdfExported') {
        playSound(msg.success ? 'save' : 'error');
        showToast(msg.success ? 'Export PDF réussi' : 'Échec de l’export PDF');
      } else if (msg.action === 'error') {
        playSound('error');
        showToast(msg.message || 'Une erreur est survenue');
      } else if (msg.action === 'collabStarted') {
        onCollabStarted(msg);
      } else if (msg.action === 'collabJoined') {
        onCollabJoined(msg);
      } else if (msg.action === 'collabRemoteSync') {
        onCollabRemoteSync(msg);
      } else if (msg.action === 'collabPeers') {
        collabState.peers = msg.peers || [];
        updateCollabUi();
      } else if (msg.action === 'collabMyRoleChanged') {
        collabState.myRole = msg.myRole || 'viewer';
        applyCollabReadOnly();
        updateCollabUi();
        showToast(collabState.myRole === 'editor' ? 'Accès Éditeur accordé' : 'Passé en Lecture seule');
      } else if (msg.action === 'startupCollabLink') {
        document.getElementById('collabCodeInput').value = msg.link || '';
        openCollabModal(false);
        showToast('Lien détecté — cliquez sur Rejoindre');
      } else if (msg.action === 'collabError') {
        playSound('error');
        showToast(msg.message || 'Erreur collaboration');
        resetCollabState();
      } else if (msg.action === 'collabDisconnected') {
        showToast('Session de collaboration terminée');
        resetCollabState();
      }
    });
  }

  // --- Web Audio Tactile Micro-Sounds ---
  function getAudioCtx() {
    if (!audioCtx && (window.AudioContext || window.webkitAudioContext)) {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    }
    if (audioCtx && audioCtx.state === 'suspended') audioCtx.resume();
    return audioCtx;
  }

  function playSound(kind) {
    if (!soundEnabled) return;
    const ctx = getAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);

    if (kind === 'tap') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(480, now);
      osc.frequency.exponentialRampToValueAtTime(210, now + 0.016);
      gain.gain.setValueAtTime(0.014, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.018);
      osc.start(now); osc.stop(now + 0.02);
    } else if (kind === 'switch') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(490, now + 0.04);
      gain.gain.setValueAtTime(0.013, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.05);
      osc.start(now); osc.stop(now + 0.055);
    } else if (kind === 'script') {
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(740, now);
      osc.frequency.exponentialRampToValueAtTime(1060, now + 0.022);
      gain.gain.setValueAtTime(0.014, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.026);
      osc.start(now); osc.stop(now + 0.028);
    } else if (kind === 'save') {
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, now);
      osc.frequency.setValueAtTime(783.99, now + 0.05);
      gain.gain.setValueAtTime(0.016, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
      osc.start(now); osc.stop(now + 0.13);
    } else if (kind === 'error') {
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(190, now);
      osc.frequency.exponentialRampToValueAtTime(130, now + 0.09);
      gain.gain.setValueAtTime(0.015, now);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.1);
      osc.start(now); osc.stop(now + 0.11);
    }
  }

  function playKeySound(isEnterOrSpace) {
    if (!keySoundEnabled) return;
    const ctx = getAudioCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    const jitter = 0.92 + Math.random() * 0.16;
    osc.type = 'triangle';
    const baseFreq = isEnterOrSpace ? 155 : 230;
    osc.frequency.setValueAtTime(baseFreq * jitter, now);
    osc.frequency.exponentialRampToValueAtTime(75, now + 0.025);
    gain.gain.setValueAtTime(0.055, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.03);
    osc.start(now);
    osc.stop(now + 0.032);
  }

  // Settings Modal & 7-Click Secret Keyboard Sound Toggle
  const settingsModal = document.getElementById('settingsModal');
  const swUiSound = document.getElementById('swUiSound');
  const swKeySound = document.getElementById('swKeySound');
  const swSpellcheck = document.getElementById('swSpellcheck');
  const swLightPaper = document.getElementById('swLightPaper');
  const swUiTheme = document.getElementById('swUiTheme');
  const btnUiThemeToggle = document.getElementById('btnUiThemeToggle');
  const uiThemeIcon = document.getElementById('uiThemeIcon');

  function syncAutoScriptUi() {
    const btn = document.getElementById('btnAutoScriptToggle');
    const badge = document.getElementById('autoScriptBadge');
    if (btn) {
      btn.classList.toggle('active', autoScriptEnabled);
      btn.title = autoScriptEnabled
        ? 'Formules auto activées (10_10 → 10₁₀, Ctrl+Z annule sans effacer l’espace). Cliquer pour passer en Texte brut.'
        : 'Mode Texte brut activé (10_10 reste inchangé). Cliquer pour activer les formules auto.';
    }
    if (badge) {
      badge.innerHTML = autoScriptEnabled ? 'x<sub>n</sub> Auto' : 'x_n Brut';
    }
  }

  document.getElementById('btnAutoScriptToggle')?.addEventListener('mousedown', (e) => e.preventDefault());
  document.getElementById('btnAutoScriptToggle')?.addEventListener('click', () => {
    autoScriptEnabled = !autoScriptEnabled;
    localStorage.setItem(AUTO_SCRIPT_KEY, autoScriptEnabled ? 'on' : 'off');
    syncAutoScriptUi();
    playSound('switch');
    showToast(autoScriptEnabled ? 'Formules auto : activées (10_10 → 10₁₀)' : 'Texte brut : activé (10_10 conservé)');
  });

  function setUiTheme(isLight) {
    uiLightTheme = !!isLight;
    document.body.classList.toggle('ui-light', uiLightTheme);
    localStorage.setItem(UI_THEME_KEY, uiLightTheme ? 'light' : 'dark');
    postNative({ action: 'setWindowTheme', theme: uiLightTheme ? 'light' : 'dark' });
    syncSettingsUi();
  }

  function setPaperTheme(isLight) {
    paperLightEnabled = !!isLight;
    document.body.classList.toggle('paper-light', paperLightEnabled);
    localStorage.setItem(PAPER_KEY, paperLightEnabled ? 'light' : 'dark');
    syncSettingsUi();
  }

  function syncSettingsUi() {
    swUiSound?.classList.toggle('on', soundEnabled);
    swKeySound?.classList.toggle('on', keySoundEnabled);
    swSpellcheck?.classList.toggle('on', spellcheckEnabled);
    swLightPaper?.classList.toggle('on', paperLightEnabled);
    swUiTheme?.classList.toggle('on', uiLightTheme);
    document.getElementById('btnWriteTheme')?.classList.toggle('on', paperLightEnabled);
    if (btnUiThemeToggle) {
      btnUiThemeToggle.title = uiLightTheme ? 'Thème Blanc actif — Passer en Sombre' : 'Thème Sombre actif — Passer en Blanc';
    }
    if (uiThemeIcon) {
      uiThemeIcon.innerHTML = uiLightTheme
        ? '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>'
        : '<circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>';
    }
  }

  const toggleUiThemeAction = () => {
    setUiTheme(!uiLightTheme);
    playSound('switch');
    showToast(uiLightTheme ? 'Thème d’interface : Blanc (Papier Suisse)' : 'Thème d’interface : Sombre (Obsidienne CRT)');
  };
  swUiTheme?.addEventListener('click', toggleUiThemeAction);
  btnUiThemeToggle?.addEventListener('click', toggleUiThemeAction);

  document.getElementById('btnSettings')?.addEventListener('click', () => {
    syncSettingsUi();
    settingsModal.classList.remove('is-closing');
    settingsModal.classList.add('open');
  });
  document.getElementById('btnSettingsClose')?.addEventListener('click', () => closeOverlay(settingsModal));
  settingsModal?.addEventListener('click', (e) => { if (e.target === settingsModal) closeOverlay(settingsModal); });

  swUiSound?.addEventListener('click', () => {
    soundEnabled = !soundEnabled;
    localStorage.setItem(SOUND_KEY, soundEnabled ? 'on' : 'off');
    syncSettingsUi();
    if (soundEnabled) playSound('tap');
  });
  swKeySound?.addEventListener('click', () => {
    keySoundEnabled = !keySoundEnabled;
    localStorage.setItem(KEY_SOUND_KEY, keySoundEnabled ? 'on' : 'off');
    syncSettingsUi();
    if (keySoundEnabled) playKeySound(false);
    showToast(keySoundEnabled ? 'Sons clavier activés' : 'Sons clavier désactivés');
  });
  swSpellcheck?.addEventListener('click', () => {
    spellcheckEnabled = !spellcheckEnabled;
    getPages().forEach(p => { p.spellcheck = spellcheckEnabled; });
    syncSettingsUi();
  });
  swLightPaper?.addEventListener('click', () => {
    setPaperTheme(!paperLightEnabled);
    showToast(paperLightEnabled ? 'Pages blanches activées' : 'Papier sombre activé');
  });

  // 7-click Easter Egg on Osmium brand title
  let brandClicks = 0;
  let brandClickTimer = null;
  document.getElementById('brandSecretBtn')?.addEventListener('click', () => {
    brandClicks++;
    clearTimeout(brandClickTimer);
    brandClickTimer = setTimeout(() => { brandClicks = 0; }, 2400);
    if (brandClicks >= 7) {
      brandClicks = 0;
      keySoundEnabled = !keySoundEnabled;
      localStorage.setItem(KEY_SOUND_KEY, keySoundEnabled ? 'on' : 'off');
      syncSettingsUi();
      playSound('save');
      showToast(keySoundEnabled ? 'Clavier mécanique activé (7 clics)' : 'Clavier mécanique désactivé');
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.repeat) return;
    if (['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    if (!e.ctrlKey && !e.altKey && !e.metaKey && e.target.closest('#writeEditor, #sheetTable, #slideTitleEdit, #slideBodyEdit')) {
      playKeySound(e.key === 'Enter' || e.key === ' ');
    }
  });

  document.addEventListener('pointerdown', (e) => {
    if (e.button === 0 && e.target.closest('.tactile')) playSound('tap');
  });

  // --- Dynamic Island Toast ---
  const toastEl = document.getElementById('iosToast');
  const toastMsgEl = document.getElementById('iosToastMsg');
  function showToast(msg) {
    toastMsgEl.textContent = msg;
    toastEl.classList.remove('show');
    void toastEl.offsetWidth;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2300);
  }

  // --- Security: Escaping & HTML Sanitization ---
  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function migrateLegacyHtmlClasses(html) {
    return String(html ?? '').replace(
      /\bclyde-(ascii|attn-badge|block|callout|check-|code-|col|def-|dot-|formula-|half-|img|kbd|multi-|page|split-|tag|toc|toggle)/g,
      'osmium-$1'
    );
  }

  function sanitizeHtml(dirtyHtml) {
    const parser = new DOMParser();
    const doc = parser.parseFromString(String(dirtyHtml ?? ''), 'text/html');
    ['script', 'iframe', 'object', 'embed', 'link', 'meta', 'style', 'base', 'form'].forEach(tag => {
      doc.querySelectorAll(tag).forEach(el => el.remove());
    });
    doc.querySelectorAll('*').forEach(el => {
      for (const cls of [...el.classList]) {
        if (cls.startsWith('clyde-')) {
          el.classList.remove(cls);
          el.classList.add('osmium-' + cls.slice(6));
        }
      }
      for (const attr of [...el.attributes]) {
        const name = attr.name.toLowerCase();
        const val = attr.value.trim().toLowerCase();
        if (name.startsWith('on')) el.removeAttribute(attr.name);
        if ((name === 'href' || name === 'src') && (val.startsWith('javascript:') || val.startsWith('data:text/html'))) {
          el.removeAttribute(attr.name);
        }
      }
    });
    return doc.body.innerHTML || '<p></p>';
  }

  // --- Lightweight Image Compressor (keeps RAM & storage low) ---
  function processImageFile(file, maxWidth, callback) {
    if (!file || !file.type.startsWith('image/')) return;
    const reader = new FileReader();
    reader.onload = (ev) => {
      const img = new Image();
      img.onload = () => {
        const scale = img.width > maxWidth ? maxWidth / img.width : 1;
        const w = Math.round(img.width * scale);
        const h = Math.round(img.height * scale);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, w, h);
        const outUrl = canvas.toDataURL('image/webp', 0.86);
        callback(outUrl);
      };
      img.src = ev.target.result;
    };
    reader.readAsDataURL(file);
  }

  const imgFileInput = document.getElementById('imgFileInput');
  imgFileInput.addEventListener('change', () => {
    const file = imgFileInput.files?.[0];
    if (!file) return;
    insertImageIntoTarget(file, imgPickerTarget);
    imgFileInput.value = '';
  });

  function triggerImagePicker(target) {
    imgPickerTarget = target;
    imgFileInput.click();
  }

  function insertImageIntoTarget(file, target, targetCellRef = null) {
    const maxW = target === 'sheet' ? 240 : 1200;
    processImageFile(file, maxW, (dataUrl) => {
      if (target === 'write') {
        focusWriteEditor();
        document.execCommand('insertHTML', false, `<img class="osmium-img" src="${dataUrl}" style="width:65%" alt="Image" /><p><br></p>`);
        writeEditor.dispatchEvent(new Event('input'));
        playSound('save');
        showToast('Image insérée dans le texte');
      } else if (target === 'sheet') {
        const ref = targetCellRef || window.OsmiumSheet.getAnchor();
        window.OsmiumSheet.setImage(ref, dataUrl);
        playSound('save');
        showToast(`Image insérée en ${ref}`);
      } else if (target === 'slide') {
        const item = items.find(i => i.id === activeId);
        if (!item || !item.slides[activeSlideIdx]) return;
        item.slides[activeSlideIdx].image = dataUrl;
        item.updatedAt = Date.now();
        scheduleSave();
        renderSlides(item);
        playSound('save');
        showToast('Image ajoutée à la diapositive');
      } else if (target === 'draw') {
        window.OsmiumDraw?.insertImage(dataUrl);
        playSound('save');
        showToast('Image insérée sur la toile');
      }
    });
  }

  // --- Store ---
  function loadStore() {
    try {
      const raw = localStorage.getItem(STORE_KEY);
      if (raw) items = JSON.parse(raw);
    } catch { items = []; }

    try {
      const fRaw = localStorage.getItem(FOLDERS_KEY);
      folders = fRaw ? JSON.parse(fRaw) : [];
      if (!Array.isArray(folders)) folders = [];
      folders = folders
        .filter(f => f && f.id && f.name)
        .map(f => ({
          id: String(f.id),
          name: String(f.name),
          color: f.color || FOLDER_COLORS[0],
          open: f.open !== false,
          updatedAt: f.updatedAt || Date.now()
        }));
    } catch { folders = []; }

    const validFolderIds = new Set(folders.map(f => f.id));
    let upgraded = false;
    items.forEach(it => {
      if (it && it.folderId && !validFolderIds.has(it.folderId)) {
        it.folderId = null;
        upgraded = true;
      }
      if (it && it.type === 'write' && typeof it.content === 'string' && it.content.includes('clyde-')) {
        it.content = migrateLegacyHtmlClasses(it.content);
        upgraded = true;
      }
    });
    if (upgraded) persistNow();

    if (!items.length) {
      items = [
        {
          id: 'w_1', type: 'write', title: 'Notes de Chimie & Maths', updatedAt: Date.now(), pinned: true, folderId: null,
          content: '<h1>Bienvenue dans Osmium</h1><p>Testez nos fonctionnalités modernes directement :</p><ul><li>Chimie &amp; bases : tapez <code>H_2O</code>, <code>log_{10}</code> ou <code>x^2</code> → H<sub>2</sub>O, log<sub>10</sub>, x<sup>2</sup>.</li><li>Menu rapide : tapez <code>/</code> sur une ligne pour insérer une checklist, un encadré ou un tableau.</li><li>Images : glissez-déposez une image depuis Windows (ou <code>Ctrl+V</code>) !</li></ul>'
        },
        {
          id: 's_1', type: 'sheet', title: 'Budget & Prévisions', updatedAt: Date.now() - 60000, pinned: false, folderId: null, rows: 24,
          cells: { A1: 'Poste', B1: 'Montant', A2: 'Logement', B2: '850', A3: 'Alimentation', B3: '340', A4: 'Transports', B4: '75', A5: 'Total', B5: '=SUM(B2:B4)', A6: 'Moyenne', B6: '=AVG(B2:B4)' },
          styles: { A1: 'bold', B1: 'bold', A5: 'bold', B5: 'bold' },
          images: {}
        },
        {
          id: 'p_1', type: 'slide', title: 'Présentation Osmium', updatedAt: Date.now() - 120000, pinned: false, folderId: null, theme: 'dark',
          slides: [
            { title: 'Osmium', body: 'Une suite bureautique native, fluide et ultra-légère en RAM.' },
            { title: 'Sécurité AES-256-GCM', body: 'Chiffrez vos documents sensibles localement en .osmiumlock.' }
          ]
        }
      ];
      persistNow();
    }
  }

  function persistNow() {
    localStorage.setItem(STORE_KEY, JSON.stringify(items));
    localStorage.setItem(FOLDERS_KEY, JSON.stringify(folders));
  }

  let applyingRemoteCollab = false;
  let collabSyncTimer = null;

  function scheduleSave(onDone) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      persistNow();
      if (onDone) onDone();
    }, 350);

    if (collabState.active && activeId === collabState.docId && !applyingRemoteCollab) {
      clearTimeout(collabSyncTimer);
      collabSyncTimer = setTimeout(() => {
        const doc = items.find(i => i.id === collabState.docId);
        if (doc) postNative({ action: 'collabSync', docId: doc.id, doc });
      }, 180);
    }
  }

  // --- Navigation ---
  function switchView(viewName) {
    document.querySelectorAll('.view').forEach(v => v.classList.remove('active', 'view-enter'));
    const target = document.getElementById(`view-${viewName}`);
    if (target) {
      target.classList.add('active');
      void target.offsetWidth;
      target.classList.add('view-enter');
    }
    document.querySelectorAll('.nav-item').forEach(n => n.classList.toggle('active', n.dataset.view === viewName));
    hideImgFloatBar();
    if (typeof hideTableFloatBar === 'function') hideTableFloatBar();
    playSound('switch');
    if (viewName === 'hub') {
      postNative({ action: 'setTitle', title: 'Osmium' });
      renderHub();
      window.OsmiumLiquid?.staggerChildren?.(document.querySelector('.app-cards-grid'), '.app-card', 4);
    }
    requestAnimationFrame(() => window.OsmiumLiquid?.syncAllPills?.());
  }

  document.querySelectorAll('.nav-item').forEach(btn => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.view;
      if (v === 'hub') switchView('hub');
      else {
        const first = items.find(i => i.type === v);
        if (first) openItem(first.id);
        else createItem(v);
      }
    });
  });
  document.querySelectorAll('[data-back="hub"]').forEach(btn => btn.addEventListener('click', () => switchView('hub')));

  // --- Hub & Folders (Accès rapide + Accueil) ---
  const hubSearchInput = document.getElementById('hubSearchInput');
  const folderModal = document.getElementById('folderModal');
  const folderNameInput = document.getElementById('folderNameInput');
  const moveFolderModal = document.getElementById('moveFolderModal');

  function hexAlpha(hex, alpha) {
    const clean = (hex || '#3b76f6').replace('#', '');
    if (clean.length !== 6) return `rgba(59, 118, 246, ${alpha})`;
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  function folderSvgIcon(color, size = 16) {
    return `<svg class="icon" style="width:${size}px;height:${size}px;color:${color};fill:${hexAlpha(color, 0.22)}" viewBox="0 0 24 24"><path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"></path></svg>`;
  }

  function setSelectedFolderColor(c) {
    selectedFolderColor = FOLDER_COLORS.includes(c) ? c : FOLDER_COLORS[0];
    document.querySelectorAll('#folderColorPicker .folder-color-dot').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.fcolor === selectedFolderColor);
    });
  }

  function openFolderModal(mode = 'create', folderId = null, assignDocId = null) {
    folderModalMode = mode;
    editingFolderId = folderId;
    assignNewFolderToDocId = assignDocId;
    const fld = folderId ? folders.find(f => f.id === folderId) : null;
    document.getElementById('folderModalTitle').textContent = mode === 'edit' ? 'Modifier le dossier' : 'Nouveau dossier';
    folderNameInput.value = fld ? fld.name : '';
    setSelectedFolderColor(fld ? fld.color : FOLDER_COLORS[folders.length % FOLDER_COLORS.length]);
    folderModal.classList.remove('is-closing');
    folderModal.classList.add('open');
    setTimeout(() => { folderNameInput.focus(); folderNameInput.select(); }, 20);
  }

  function commitFolderModal() {
    const name = folderNameInput.value.trim();
    if (!name) { folderNameInput.focus(); return; }
    if (folderModalMode === 'edit' && editingFolderId) {
      const fld = folders.find(f => f.id === editingFolderId);
      if (fld) {
        fld.name = name;
        fld.color = selectedFolderColor;
        fld.updatedAt = Date.now();
        persistNow();
        renderHub();
        playSound('save');
        showToast('Dossier mis à jour');
      }
    } else {
      const fld = {
        id: `fld_${Date.now()}`,
        name,
        color: selectedFolderColor,
        open: true,
        updatedAt: Date.now()
      };
      folders.unshift(fld);
      if (assignNewFolderToDocId) {
        const doc = items.find(i => i.id === assignNewFolderToDocId);
        if (doc) doc.folderId = fld.id;
        assignNewFolderToDocId = null;
      }
      persistNow();
      renderHub();
      playSound('save');
      showToast(`Dossier « ${name} » créé`);
    }
    closeOverlay(folderModal);
  }

  function deleteFolder(folderId) {
    const fld = folders.find(f => f.id === folderId);
    if (!fld) return;
    items.forEach(it => { if (it.folderId === folderId) it.folderId = null; });
    folders = folders.filter(f => f.id !== folderId);
    if (activeFolderId === folderId) activeFolderId = null;
    persistNow();
    renderHub();
    playSound('tap');
    showToast(`Dossier « ${fld.name} » supprimé (documents conservés à la racine)`);
  }

  function moveDocToFolder(docId, targetFolderId) {
    const doc = items.find(i => i.id === docId);
    if (!doc) return;
    const prev = doc.folderId || null;
    const next = targetFolderId || null;
    if (prev === next) return;
    doc.folderId = next;
    doc.updatedAt = Date.now();
    if (next) {
      const fld = folders.find(f => f.id === next);
      if (fld) {
        fld.open = true;
        showToast(`Classé dans « ${fld.name} »`);
      }
    } else {
      showToast('Document replacé à l’Accueil');
    }
    persistNow();
    playSound('switch');
    renderHub();
  }

  function openMoveFolderModal(docId) {
    const doc = items.find(i => i.id === docId);
    if (!doc) return;
    pendingMoveDocId = docId;
    document.getElementById('moveFolderSubtitle').textContent = `Document : « ${doc.title} »`;
    const list = document.getElementById('moveFolderList');
    list.innerHTML = '';

    const rootBtn = document.createElement('button');
    rootBtn.className = 'move-folder-opt tactile' + (!doc.folderId ? ' current' : '');
    rootBtn.innerHTML = `<span style="display:inline-flex;align-items:center;gap:8px"><svg class="icon" style="width:15px;height:15px" viewBox="0 0 24 24"><rect x="3" y="3" width="7" height="7" rx="1.5"></rect><rect x="14" y="3" width="7" height="7" rx="1.5"></rect><rect x="3" y="14" width="7" height="7" rx="1.5"></rect><rect x="14" y="14" width="7" height="7" rx="1.5"></rect></svg> Accueil (racine)</span>${!doc.folderId ? '<span style="font-size:11px;color:var(--accent)">Actuel</span>' : ''}`;
    rootBtn.addEventListener('click', () => { moveDocToFolder(docId, null); closeOverlay(moveFolderModal); });
    list.appendChild(rootBtn);

    folders.forEach(fld => {
      const isCur = doc.folderId === fld.id;
      const b = document.createElement('button');
      b.className = 'move-folder-opt tactile' + (isCur ? ' current' : '');
      b.innerHTML = `<span style="display:inline-flex;align-items:center;gap:8px">${folderSvgIcon(fld.color, 15)} ${escapeHtml(fld.name)}</span>${isCur ? '<span style="font-size:11px;color:var(--accent)">Actuel</span>' : ''}`;
      b.addEventListener('click', () => { moveDocToFolder(docId, fld.id); closeOverlay(moveFolderModal); });
      list.appendChild(b);
    });

    moveFolderModal.classList.remove('is-closing');
    moveFolderModal.classList.add('open');
  }

  function wireDropTarget(el, getTargetFolderId) {
    el.addEventListener('dragover', (e) => {
      if (!draggedDocId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      el.classList.add('drop-target');
    });
    el.addEventListener('dragleave', (e) => {
      if (!el.contains(e.relatedTarget)) el.classList.remove('drop-target');
    });
    el.addEventListener('drop', (e) => {
      el.classList.remove('drop-target');
      const docId = draggedDocId || e.dataTransfer?.getData('text/osmium-doc');
      if (!docId) return;
      e.preventDefault();
      e.stopPropagation();
      draggedDocId = null;
      moveDocToFolder(docId, getTargetFolderId());
    });
  }

  function wireDraggableDoc(el, docId) {
    el.setAttribute('draggable', 'true');
    el.addEventListener('dragstart', (e) => {
      draggedDocId = docId;
      el.classList.add('dragging');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/osmium-doc', docId);
      }
    });
    el.addEventListener('dragend', () => {
      draggedDocId = null;
      el.classList.remove('dragging');
      document.querySelectorAll('.drop-target').forEach(d => d.classList.remove('drop-target'));
    });
  }

  document.querySelectorAll('#folderColorPicker .folder-color-dot').forEach(btn => {
    btn.addEventListener('click', () => setSelectedFolderColor(btn.dataset.fcolor));
  });
  document.getElementById('btnFolderCancel')?.addEventListener('click', () => closeOverlay(folderModal));
  document.getElementById('btnFolderConfirm')?.addEventListener('click', commitFolderModal);
  folderNameInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); commitFolderModal(); } });
  folderModal?.addEventListener('click', (e) => { if (e.target === folderModal) closeOverlay(folderModal); });

  document.getElementById('btnMoveFolderClose')?.addEventListener('click', () => closeOverlay(moveFolderModal));
  document.getElementById('btnMoveCreateFolder')?.addEventListener('click', () => {
    const docId = pendingMoveDocId;
    closeOverlay(moveFolderModal);
    setTimeout(() => openFolderModal('create', null, docId), 170);
  });
  moveFolderModal?.addEventListener('click', (e) => { if (e.target === moveFolderModal) closeOverlay(moveFolderModal); });

  document.getElementById('btnNewFolderSidebar')?.addEventListener('click', () => openFolderModal('create'));
  document.getElementById('btnHubNewFolder')?.addEventListener('click', () => openFolderModal('create'));
  document.getElementById('btnHubFoldersPlus')?.addEventListener('click', () => openFolderModal('create'));
  const hubBackBtn = document.getElementById('btnHubFolderBack');
  if (hubBackBtn) {
    hubBackBtn.addEventListener('click', () => { activeFolderId = null; renderHub(); });
    wireDropTarget(hubBackBtn, () => null);
  }
  document.getElementById('btnHubFolderRename')?.addEventListener('click', () => { if (activeFolderId) openFolderModal('edit', activeFolderId); });
  document.getElementById('btnHubFolderColor')?.addEventListener('click', () => { if (activeFolderId) openFolderModal('edit', activeFolderId); });

  document.querySelectorAll('#hubFilterBar .seg-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#hubFilterBar .seg-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      hubFilter = btn.dataset.filter;
      renderHub();
      requestAnimationFrame(() => window.OsmiumLiquid?.syncAllPills?.());
    });
  });
  hubSearchInput.addEventListener('input', () => renderHub(true));

  function renderHub(skipStagger = false) {
    const grid = document.getElementById('hubFilesGrid');
    const mini = document.getElementById('recentMiniList');
    const foldersGrid = document.getElementById('hubFoldersGrid');
    const foldersSection = document.getElementById('hubFoldersSection');
    const breadcrumb = document.getElementById('hubBreadcrumb');
    grid.innerHTML = '';
    mini.innerHTML = '';
    if (foldersGrid) foldersGrid.innerHTML = '';

    if (activeFolderId && !folders.some(f => f.id === activeFolderId)) {
      activeFolderId = null;
    }

    document.getElementById('badgeWrite').textContent = items.filter(i => i.type === 'write').length;
    document.getElementById('badgeSheet').textContent = items.filter(i => i.type === 'sheet').length;
    document.getElementById('badgeSlide').textContent = items.filter(i => i.type === 'slide').length;
    const badgeDrawEl = document.getElementById('badgeDraw');
    if (badgeDrawEl) badgeDrawEl.textContent = items.filter(i => i.type === 'draw').length;
    document.querySelectorAll('#hubFilterBar .seg-btn').forEach(btn => {
      const f = btn.dataset.filter;
      const cnt = f === 'all' ? items.length : f === 'pinned' ? items.filter(i => i.pinned).length : items.filter(i => i.type === f).length;
      btn.title = `${cnt} document${cnt > 1 ? 's' : ''}`;
    });

    const folderMap = new Map(folders.map(f => [f.id, f]));
    const countByFolder = {};
    items.forEach(it => {
      if (it.folderId) countByFolder[it.folderId] = (countByFolder[it.folderId] || 0) + 1;
    });

    const curFolder = activeFolderId ? folderMap.get(activeFolderId) : null;
    if (breadcrumb) {
      breadcrumb.classList.toggle('hidden', !curFolder);
      if (curFolder) {
        document.getElementById('hubFolderCrumbTitle').innerHTML = `${folderSvgIcon(curFolder.color, 16)} <span>${escapeHtml(curFolder.name)}</span>`;
      }
    }

    const q = hubSearchInput.value.trim().toLowerCase();
    const isFiltering = !!q || hubFilter !== 'all';

    if (foldersSection && foldersGrid) {
      foldersSection.classList.toggle('hidden', !!curFolder || (isFiltering && folders.length === 0));
      if (!curFolder) {
        const visibleFolders = q ? folders.filter(f => f.name.toLowerCase().includes(q)) : folders;
        if (!visibleFolders.length && !q) {
          const empty = document.createElement('div');
          empty.className = 'hub-folders-empty';
          empty.innerHTML = `<span>Classez vos documents par thème ou cours dans des dossiers (glisser-déposer supporté).</span><button class="pill-btn tactile" id="btnEmptyFolderCreate">+ Créer un dossier</button>`;
          foldersGrid.appendChild(empty);
          empty.querySelector('#btnEmptyFolderCreate')?.addEventListener('click', () => openFolderModal('create'));
        } else {
          visibleFolders.forEach(fld => {
            const count = countByFolder[fld.id] || 0;
            const fc = document.createElement('div');
            fc.className = 'folder-card tactile';
            fc.dataset.folderId = fld.id;
            fc.innerHTML = `
              <div class="folder-icon-badge" style="background:linear-gradient(145deg, ${hexAlpha(fld.color, 0.28)}, ${hexAlpha(fld.color, 0.12)})">
                ${folderSvgIcon(fld.color, 18)}
              </div>
              <div class="folder-card-info">
                <div class="folder-card-name">${escapeHtml(fld.name)}</div>
                <div class="folder-card-count">${count} document${count > 1 ? 's' : ''}</div>
              </div>
            `;
            fc.addEventListener('click', () => {
              activeFolderId = fld.id;
              playSound('tap');
              renderHub();
            });
            wireDropTarget(fc, () => fld.id);
            foldersGrid.appendChild(fc);
          });
        }
      }
    }

    const hubDateEl = document.getElementById('hubDateLabel');
    if (hubDateEl) {
      const dateFmt = new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase();
      hubDateEl.textContent = `${dateFmt} · OSMIUM`;
    }

    const sorted = [...items].sort((a, b) => b.updatedAt - a.updatedAt);

    const visibleDocs = sorted.filter(it => {
      if (curFolder) {
        if (it.folderId !== curFolder.id) return false;
      } else if (!isFiltering) {
        if (it.folderId) return false;
      }
      if (hubFilter === 'pinned' && !it.pinned) return false;
      if ((hubFilter === 'write' || hubFilter === 'sheet' || hubFilter === 'slide' || hubFilter === 'draw') && it.type !== hubFilter) return false;
      if (q && !it.title.toLowerCase().includes(q)) return false;
      return true;
    });

    if (!visibleDocs.length) {
      const emptyBox = document.createElement('div');
      emptyBox.className = 'hub-empty-state';
      const emptyTitle = q
        ? `Aucun résultat pour « ${hubSearchInput.value.trim()} »`
        : curFolder
          ? `« ${curFolder.name} » est vide`
          : hubFilter === 'pinned'
            ? 'Aucun favori épinglé'
            : 'Aucun document hors dossier';
      const emptySub = q
        ? 'Essayez un autre mot-clé ou réinitialisez la recherche.'
        : curFolder
          ? 'Créez un document directement ici ou glissez-y une carte depuis l’Accueil.'
          : hubFilter === 'pinned'
            ? 'Cliquez sur l’étoile d’un document pour le retrouver ici.'
            : 'Créez un nouveau document ci-dessus pour commencer.';
      const btnLbl = q ? 'Effacer la recherche' : '+ Nouveau document Write';
      emptyBox.innerHTML = `
        <div class="hub-empty-icon"><svg class="icon" viewBox="0 0 24 24"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline></svg></div>
        <div class="hub-empty-title">${escapeHtml(emptyTitle)}</div>
        <div class="hub-empty-sub">${escapeHtml(emptySub)}</div>
        <button class="pill-btn tactile" id="btnHubEmptyAction" style="margin-top:6px">${escapeHtml(btnLbl)}</button>
      `;
      grid.appendChild(emptyBox);
      emptyBox.querySelector('#btnHubEmptyAction')?.addEventListener('click', () => {
        if (q) { hubSearchInput.value = ''; renderHub(); hubSearchInput.focus(); }
        else createItem('write');
      });
    } else {
      visibleDocs.forEach(item => {
        const badgeColor = item.type === 'write' ? 'icon-write' : item.type === 'sheet' ? 'icon-sheet' : item.type === 'draw' ? 'icon-draw' : 'icon-slide';
        const label = item.type === 'write' ? 'Write' : item.type === 'sheet' ? 'Sheet' : item.type === 'draw' ? 'Draw' : 'Slide';
        const dt = new Date(item.updatedAt || Date.now());
        const now = new Date();
        const hm = dt.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
        const diffMs = now - dt;
        const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const startYest = startToday - 86400000;
        const metaLabel = diffMs >= 0 && diffMs < 60000
          ? 'À l’instant'
          : dt.getTime() >= startToday
            ? `Aujourd’hui · ${hm}`
            : dt.getTime() >= startYest
              ? `Hier · ${hm}`
              : `${dt.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' })} · ${hm}`;
        const parentFld = !curFolder && item.folderId ? folderMap.get(item.folderId) : null;

        const card = document.createElement('div');
        card.className = 'file-card tactile';
        card.dataset.docId = item.id;
        card.innerHTML = `
          <div class="file-card-top">
            <span class="file-type-pill ${badgeColor}">${label}</span>
            <button class="file-pin tactile ${item.pinned ? 'pinned' : ''}" title="Favori"><svg class="icon" style="width:13.5px;height:13.5px;${item.pinned ? 'fill:currentColor;' : ''}" viewBox="0 0 24 24"><polygon points="12 2 15.09 8.26 22 9.27 17 14.14 18.18 21.02 12 17.77 5.82 21.02 7 14.14 2 9.27 8.91 8.26 12 2"></polygon></svg></button>
          </div>
          <div class="file-card-title">${escapeHtml(item.title)}</div>
          <div class="file-card-footer">
            <div class="file-card-meta">${escapeHtml(metaLabel)}</div>
            ${parentFld ? `<span class="file-folder-chip" style="border-color:${hexAlpha(parentFld.color, 0.35)}">${escapeHtml(parentFld.name)}</span>` : ''}
          </div>
        `;
        card.addEventListener('click', (e) => {
          if (e.target.closest('.file-pin')) {
            item.pinned = !item.pinned;
            persistNow();
            renderHub(true);
            return;
          }
          openItem(item.id);
        });
        wireDraggableDoc(card, item.id);
        grid.appendChild(card);
      });
    }

    if (!skipStagger && window.OsmiumLiquid?.staggerChildren) {
      if (foldersGrid && !curFolder) window.OsmiumLiquid.staggerChildren(foldersGrid, '.folder-card', 10);
      window.OsmiumLiquid.staggerChildren(grid, '.file-card', 14);
    }

    // Sidebar Quick Access: Collapsible Folders + Root Recents
    folders.forEach(fld => {
      const fldWrap = document.createElement('div');
      fldWrap.className = 'mini-folder' + (fld.open ? ' is-open' : '');
      const fDocs = sorted.filter(it => it.folderId === fld.id);

      const row = document.createElement('div');
      row.className = 'mini-folder-row tactile' + (activeFolderId === fld.id ? ' active-folder' : '');
      row.dataset.folderId = fld.id;
      row.innerHTML = `
        <svg class="icon mini-folder-chevron" viewBox="0 0 24 24"><polyline points="9 18 15 12 9 6"></polyline></svg>
        ${folderSvgIcon(fld.color, 14.5)}
        <span class="mini-doc-title" style="color:var(--text-primary)">${escapeHtml(fld.name)}</span>
        <span class="mini-folder-count">${fDocs.length}</span>
      `;
      row.addEventListener('click', () => {
        fld.open = !fld.open;
        fldWrap.classList.toggle('is-open', fld.open);
        persistNow();
        playSound('tap');
      });
      row.addEventListener('dblclick', (e) => {
        e.stopPropagation();
        fld.open = true;
        activeFolderId = fld.id;
        switchView('hub');
      });
      wireDropTarget(row, () => fld.id);

      const body = document.createElement('div');
      body.className = 'mini-folder-body';
      const inner = document.createElement('div');
      inner.className = 'mini-folder-items';
      if (!fDocs.length) {
        const em = document.createElement('div');
        em.className = 'mini-folder-empty';
        em.textContent = 'Glissez un doc ici';
        inner.appendChild(em);
      } else {
        fDocs.forEach(item => {
          const m = document.createElement('div');
          m.className = 'mini-doc tactile';
          m.dataset.docId = item.id;
          const dotColor = item.type === 'write' ? 'var(--accent)' : item.type === 'sheet' ? 'var(--green)' : item.type === 'draw' ? '#2dd4bf' : 'var(--blue)';
          m.innerHTML = `<span style="width:7px;height:7px;border-radius:50%;background:${dotColor};flex-shrink:0"></span><span class="mini-doc-title">${escapeHtml(item.title)}</span>`;
          m.addEventListener('click', () => openItem(item.id));
          wireDraggableDoc(m, item.id);
          inner.appendChild(m);
        });
      }
      body.appendChild(inner);
      fldWrap.appendChild(row);
      fldWrap.appendChild(body);
      mini.appendChild(fldWrap);
    });

    const rootDocs = sorted.filter(it => !it.folderId);
    (rootDocs.length || !folders.length ? rootDocs : sorted).slice(0, 8).forEach(item => {
      const m = document.createElement('div');
      m.className = 'mini-doc tactile';
      m.dataset.docId = item.id;
      const dotColor = item.type === 'write' ? 'var(--accent)' : item.type === 'sheet' ? 'var(--green)' : item.type === 'draw' ? '#2dd4bf' : 'var(--blue)';
      m.innerHTML = `<span style="width:7px;height:7px;border-radius:50%;background:${dotColor};flex-shrink:0"></span><span class="mini-doc-title">${escapeHtml(item.title)}</span>`;
      m.addEventListener('click', () => openItem(item.id));
      wireDraggableDoc(m, item.id);
      mini.appendChild(m);
    });
  }

  function createItem(type, explicitFolderId = undefined) {
    const id = `${type[0]}_${Date.now()}`;
    const targetFolder = explicitFolderId !== undefined ? explicitFolderId : activeFolderId;
    const base = { id, type, updatedAt: Date.now(), pinned: false, folderId: targetFolder || null };
    if (type === 'write') items.unshift({ ...base, title: 'Nouveau document', content: '<p></p>' });
    if (type === 'sheet') items.unshift({ ...base, title: 'Nouvelle feuille', rows: 24, cells: {}, styles: {}, images: {} });
    if (type === 'slide') items.unshift({ ...base, title: 'Nouvelle présentation', theme: 'dark', slides: [{ title: 'Titre', body: 'Sous-titre...' }] });
    if (type === 'draw') items.unshift({ ...base, title: 'Nouvelle maquette', boardBg: paperLightEnabled ? 'dots' : 'dark', viewport: { x: 0, y: 0, zoom: 1 }, elements: [] });
    persistNow();
    renderHub();
    openItem(id);
  }

  document.getElementById('createWrite').addEventListener('click', () => createItem('write'));
  document.getElementById('createSheet').addEventListener('click', () => createItem('sheet'));
  document.getElementById('createSlide').addEventListener('click', () => createItem('slide'));
  document.getElementById('createDraw')?.addEventListener('click', () => createItem('draw'));
  document.getElementById('btnHubOpen').addEventListener('click', () => postNative({ action: 'openFile' }));

  function importOpenedFile(msg) {
    if (msg.ext === '.osmiumdraw') {
      try {
        const parsed = JSON.parse(msg.content);
        const it = {
          id: `d_${Date.now()}`, type: 'draw',
          title: parsed.title || msg.name || 'Dessin importé',
          updatedAt: Date.now(), pinned: false,
          boardBg: parsed.boardBg || 'dots',
          viewport: parsed.viewport || { x: 0, y: 0, zoom: 1 },
          elements: Array.isArray(parsed.elements) ? parsed.elements : []
        };
        items.unshift(it);
        persistNow();
        openItem(it.id);
        showToast('Projet Draw ouvert');
        return;
      } catch {
        showToast('Fichier Draw invalide');
        return;
      }
    }
    if (msg.ext === '.csv') {
      const cells = {};
      const lines = msg.content.replace(/^\uFEFF/, '').split(/\r?\n/);
      lines.forEach((line, rIdx) => {
        if (!line.trim()) return;
        const cols = line.split(',').map(c => c.replace(/^"|"$/g, '').replace(/""/g, '"'));
        cols.forEach((val, cIdx) => {
          if (cIdx < 12) cells[String.fromCharCode(65 + cIdx) + (rIdx + 1)] = val;
        });
      });
      const it = {
        id: `s_${Date.now()}`, type: 'sheet', title: msg.name || 'Import CSV', updatedAt: Date.now(), pinned: false,
        sheets: [{ name: 'Feuille 1', cells, styles: {}, images: {}, cols: 16, rows: Math.max(35, lines.length + 5), frozenRow: false, condRules: [] }]
      };
      items.unshift(it);
      persistNow();
      openItem(it.id);
      showToast('Tableau CSV importé');
      return;
    }

    const html = msg.ext === '.txt' || msg.ext === '.md'
      ? `<p>${escapeHtml(msg.content).replace(/\n/g, '</p><p>')}</p>`
      : sanitizeHtml(msg.content);

    const filePath = ((msg.ext === '.osmium' || msg.ext === '.clyde') && msg.path) ? msg.path : '';
    const it = { id: `w_${Date.now()}`, type: 'write', title: msg.name || 'Document importé', updatedAt: Date.now(), pinned: false, content: html, filePath };
    items.unshift(it);
    persistNow();
    openItem(it.id);
    showToast('Document ouvert');
  }

  function importOpenedXlsx(msg) {
    const sheets = (msg.sheets || []).map(s => ({
      name: s.name || 'Feuille',
      cells: s.cells || {},
      styles: {}, images: {}, cols: 20, rows: 45, frozenRow: false, condRules: []
    }));
    const it = { id: `s_${Date.now()}`, type: 'sheet', title: msg.name || 'Classeur Excel', updatedAt: Date.now(), pinned: false, sheets };
    items.unshift(it);
    persistNow();
    openItem(it.id);
    showToast(`Excel importé (${sheets.length} feuille${sheets.length > 1 ? 's' : ''})`);
  }

  // --- Scoped Single-Document Collaboration (Links + Role Permissions) ---
  const collabModal = document.getElementById('collabModal');
  const collabState = { active: false, role: null, myRole: 'editor', docId: null, inviteLink: '', localLink: '', peers: [] };

  function isReadOnlyHere() {
    return collabState.active && activeId === collabState.docId && collabState.role === 'guest' && collabState.myRole !== 'editor';
  }

  function applyCollabReadOnly() {
    const ro = isReadOnlyHere();
    getPages().forEach(p => { p.contentEditable = ro ? 'false' : 'true'; });
    document.getElementById('writeTitle').readOnly = ro;
    document.getElementById('sheetTitle').readOnly = ro;
    document.getElementById('slideTitle').readOnly = ro;
    document.getElementById('slideTitleEdit').contentEditable = ro ? 'false' : 'true';
    document.getElementById('slideBodyEdit').contentEditable = ro ? 'false' : 'true';
    window.OsmiumSheet?.setReadOnly?.(ro);
    window.OsmiumDraw?.setReadOnly?.(ro);
  }

  function updateCollabUi() {
    const isLive = collabState.active;
    document.getElementById('collabStatusPill').textContent = isLive
      ? (collabState.role === 'host' ? `Hôte • ${collabState.peers.length} en ligne` : (collabState.myRole === 'editor' ? 'Éditeur' : 'Lecteur seul'))
      : 'Hors ligne';
    document.getElementById('collabInactivePane').style.display = isLive ? 'none' : 'flex';
    document.getElementById('collabActivePane').style.display = isLive ? 'flex' : 'none';
    document.getElementById('collabCodeBox').style.display = (isLive && collabState.role === 'host') ? 'flex' : 'none';
    document.getElementById('collabInviteText').value = collabState.inviteLink || '';
    document.getElementById('collabLocalText').textContent = collabState.localLink || '';

    const peersEl = document.getElementById('collabPeersList');
    peersEl.innerHTML = '';
    collabState.peers.forEach(p => {
      const row = document.createElement('div');
      row.className = 'collab-peer-row';
      const isHostRow = p.role === 'host';
      const roleLabel = isHostRow ? 'Hôte' : (p.role === 'editor' ? 'Éditeur' : 'Lecteur');
      let controlsHtml = `<span class="save-pill">${roleLabel}</span>`;
      if (collabState.role === 'host' && !isHostRow) {
        controlsHtml = `
          <div style="display:flex;gap:4px;align-items:center">
            <button class="icon-pill-btn tactile" data-toggle-role="${escapeHtml(p.id)}" data-cur="${p.role}">${p.role === 'editor' ? 'Éditeur ⇄' : 'Lecteur ⇄'}</button>
            <button class="icon-pill-btn tactile" data-kick-peer="${escapeHtml(p.id)}" style="color:#f87171" title="Retirer">×</button>
          </div>`;
      }
      row.innerHTML = `<span><span style="color:var(--green)">●</span> ${escapeHtml(p.name)}</span>${controlsHtml}`;
      peersEl.appendChild(row);
    });

    document.querySelectorAll('.btn-collab').forEach(btn => {
      const sameDoc = isLive && activeId === collabState.docId;
      btn.classList.toggle('live', sameDoc);
      btn.textContent = sameDoc
        ? (collabState.myRole === 'viewer' ? `👁 Lecture (${collabState.peers.length})` : `👥 ${collabState.peers.length} en ligne`)
        : '👥 Collaborer';
    });
  }

  document.getElementById('collabPeersList')?.addEventListener('click', (e) => {
    const toggleBtn = e.target.closest('[data-toggle-role]');
    if (toggleBtn) {
      const nextRole = toggleBtn.dataset.cur === 'editor' ? 'viewer' : 'editor';
      postNative({ action: 'collabSetRole', peerId: toggleBtn.dataset.toggleRole, role: nextRole });
      return;
    }
    const kickBtn = e.target.closest('[data-kick-peer]');
    if (kickBtn) postNative({ action: 'collabKick', peerId: kickBtn.dataset.kickPeer });
  });

  document.getElementById('collabLiveDefaultRole')?.addEventListener('change', (e) => {
    postNative({ action: 'collabSetDefaultRole', role: e.target.value });
  });

  function resetCollabState() {
    collabState.active = false;
    collabState.role = null;
    collabState.myRole = 'editor';
    collabState.docId = null;
    collabState.inviteLink = '';
    collabState.localLink = '';
    collabState.peers = [];
    applyCollabReadOnly();
    updateCollabUi();
  }

  function openCollabModal(allowHost = true) {
    document.getElementById('btnCollabHost').style.display = allowHost && activeId ? 'inline-flex' : 'none';
    updateCollabUi();
    collabModal.classList.add('open');
  }

  document.querySelectorAll('.btn-collab').forEach(b => b.addEventListener('click', () => openCollabModal(true)));
  document.getElementById('btnHubJoinCollab')?.addEventListener('click', () => openCollabModal(false));
  document.getElementById('btnCollabClose')?.addEventListener('click', () => collabModal.classList.remove('open'));

  document.getElementById('btnCollabHost')?.addEventListener('click', () => {
    const doc = items.find(i => i.id === activeId);
    if (!doc) return;
    const userName = document.getElementById('collabUserInput').value.trim() || 'Hôte';
    const defaultRole = document.getElementById('collabDefaultRole').value || 'editor';
    document.getElementById('collabLiveDefaultRole').value = defaultRole;
    postNative({ action: 'collabHost', docId: doc.id, doc, userName, defaultRole });
  });

  document.getElementById('btnCollabJoin')?.addEventListener('click', () => {
    const code = document.getElementById('collabCodeInput').value.trim();
    const userName = document.getElementById('collabUserInput').value.trim() || 'Invité';
    if (!code) { showToast('Collez un lien d’invitation'); return; }
    postNative({ action: 'collabJoin', code, userName });
  });

  document.getElementById('btnCopyInvite')?.addEventListener('click', () => {
    navigator.clipboard?.writeText(collabState.inviteLink);
    showToast('Lien d’invitation copié !');
  });
  document.getElementById('btnCopyLocal')?.addEventListener('click', () => {
    navigator.clipboard?.writeText(collabState.localLink);
    showToast('Lien local copié !');
  });

  document.getElementById('btnCollabStop')?.addEventListener('click', () => {
    postNative({ action: 'collabLeave' });
    resetCollabState();
    collabModal.classList.remove('open');
    showToast('Partage arrêté');
  });

  function onCollabStarted(msg) {
    collabState.active = true;
    collabState.role = 'host';
    collabState.myRole = 'editor';
    collabState.docId = msg.docId;
    collabState.inviteLink = msg.inviteLink || '';
    collabState.localLink = msg.localLink || '';
    collabState.peers = msg.peers || [];
    updateCollabUi();
    playSound('save');
    showToast('Lien de partage prêt !');
  }

  function onCollabJoined(msg) {
    const shared = msg.doc;
    if (!shared || !shared.id) return;
    if (shared.type === 'write' && shared.content) shared.content = sanitizeHtml(shared.content);

    const existingIdx = items.findIndex(i => i.id === shared.id);
    if (existingIdx >= 0) items[existingIdx] = shared;
    else items.unshift(shared);
    persistNow();

    collabState.active = true;
    collabState.role = 'guest';
    collabState.myRole = msg.myRole || 'editor';
    collabState.docId = shared.id;
    collabState.peers = msg.peers || [];
    collabModal.classList.remove('open');
    openItem(shared.id);
    applyCollabReadOnly();
    updateCollabUi();
    playSound('save');
    showToast(`Connecté (${collabState.myRole === 'editor' ? 'Éditeur' : 'Lecteur seul'})`);
  }

  function onCollabRemoteSync(msg) {
    if (!collabState.active || msg.docId !== collabState.docId || !msg.doc) return;
    const remote = msg.doc;
    if (remote.type === 'write' && remote.content) remote.content = sanitizeHtml(remote.content);

    const idx = items.findIndex(i => i.id === msg.docId);
    if (idx < 0) return;
    items[idx] = remote;
    persistNow();

    if (activeId !== msg.docId) return;
    applyingRemoteCollab = true;
    try {
      if (remote.type === 'write') {
        writeTitle.value = remote.title;
        if (getWriteHtml() !== remote.content) {
          setWriteHtml(remote.content);
          updateWriteMetrics();
        }
        writeSavePill.textContent = `Modifié par ${msg.sender}`;
      } else if (remote.type === 'sheet') {
        window.OsmiumSheet.open(remote);
      } else if (remote.type === 'slide') {
        openSlide(remote);
      } else if (remote.type === 'draw') {
        openDraw(remote);
      }
      applyCollabReadOnly();
    } finally {
      applyingRemoteCollab = false;
    }
  }

  function openItem(id) {
    const item = items.find(i => i.id === id);
    if (!item) return;
    activeId = id;
    postNative({ action: 'setTitle', title: `${item.title} — Osmium` });
    if (item.type === 'write') openWrite(item);
    if (item.type === 'sheet') openSheet(item);
    if (item.type === 'slide') openSlide(item);
    if (item.type === 'draw') openDraw(item);
    applyCollabReadOnly();
    updateCollabUi();
  }

  // --- Universal Apple / iOS Right-Click Context Menu ---
  const ctxMenu = document.getElementById('iosContextMenu');

  function showContextMenu(x, y, entries) {
    ctxMenu.innerHTML = '';
    entries.forEach(ent => {
      if (ent === '---') {
        const sep = document.createElement('div');
        sep.className = 'ctx-sep';
        ctxMenu.appendChild(sep);
        return;
      }
      const btn = document.createElement('button');
      btn.className = 'ctx-item tactile' + (ent.danger ? ' danger' : '');
      btn.innerHTML = `<span>${escapeHtml(ent.label)}</span>${ent.kbd ? `<span class="ctx-kbd">${escapeHtml(ent.kbd)}</span>` : ''}`;
      btn.addEventListener('click', () => {
        ctxMenu.classList.remove('open');
        ent.run();
      });
      ctxMenu.appendChild(btn);
    });

    const menuLeft = Math.min(x, window.innerWidth - 230);
    const menuTop = Math.min(y, window.innerHeight - Math.min(360, entries.length * 36 + 20));
    ctxMenu.style.left = menuLeft + 'px';
    ctxMenu.style.top = menuTop + 'px';
    ctxMenu.classList.remove('open', 'is-closing');
    void ctxMenu.offsetWidth;
    window.OsmiumLiquid?.setOriginFromPoint?.(ctxMenu, x, y, menuLeft, menuTop);
    ctxMenu.classList.add('open');
    playSound('tap');
  }

  document.addEventListener('click', (e) => {
    if (!e.target.closest('#iosContextMenu')) closeOverlay(ctxMenu);
  });

  document.addEventListener('contextmenu', (e) => {
    e.preventDefault();

    // 0. Folder card (Hub) or Folder row (Quick Access)
    const fldEl = e.target.closest('[data-folder-id]');
    if (fldEl) {
      const fid = fldEl.dataset.folderId;
      const fld = folders.find(f => f.id === fid);
      if (!fld) return;
      showContextMenu(e.clientX, e.clientY, [
        { label: 'Ouvrir dans l’Accueil', run: () => { activeFolderId = fid; switchView('hub'); } },
        { label: 'Copier le dossier pour IA', run: () => copyAiContextQuick({ scope: 'folder', targetFolderId: fid }) },
        { label: 'Aperçu & Export IA (.md)…', run: () => openAiExportModal({ scope: 'folder', targetFolderId: fid }) },
        '---',
        { label: 'Nouveau Write ici', run: () => createItem('write', fid) },
        { label: 'Nouveau Sheet ici', run: () => createItem('sheet', fid) },
        { label: 'Nouveau Slide ici', run: () => createItem('slide', fid) },
        { label: 'Nouveau Draw ici', run: () => createItem('draw', fid) },
        '---',
        { label: 'Renommer / Couleur', run: () => openFolderModal('edit', fid) },
        { label: 'Supprimer le dossier', danger: true, run: () => deleteFolder(fid) }
      ]);
      return;
    }

    // 1. Hub card or Sidebar recent item
    const docEl = e.target.closest('[data-doc-id]');
    if (docEl) {
      const id = docEl.dataset.docId;
      const item = items.find(i => i.id === id);
      if (!item) return;
      showContextMenu(e.clientX, e.clientY, [
        { label: 'Ouvrir', run: () => openItem(id) },
        { label: 'Copier pour IA', run: () => copyAiContextQuick({ scope: 'current', targetDocId: id }) },
        { label: 'Aperçu & Export IA (.md)…', run: () => openAiExportModal({ scope: 'current', targetDocId: id }) },
        '---',
        { label: 'Renommer', run: () => openRenameModal(id) },
        { label: 'Classer dans un dossier…', run: () => openMoveFolderModal(id) },
        ...(item.folderId ? [{ label: 'Retirer du dossier', run: () => moveDocToFolder(id, null) }] : []),
        { label: item.pinned ? 'Retirer des favoris' : 'Épingler en favori', run: () => { item.pinned = !item.pinned; persistNow(); renderHub(); } },
        { label: 'Dupliquer', run: () => duplicateItem(id) },
        '---',
        { label: 'Supprimer', danger: true, run: () => { items = items.filter(i => i.id !== id); persistNow(); renderHub(); showToast('Document supprimé'); } }
      ]);
      return;
    }

    // 2. Inside Osmium Write editor
    if (e.target.closest('#writeEditor')) {
      const ctxCodePre = e.target.closest('.osmium-code-pre');
      const ctxCell = e.target.closest('td, th');
      const tableMenu = ctxCell ? (() => {
        const tbl = ctxCell.closest('table');
        const selCells = getSelectedTableCells(tbl);
        const canSplit = (ctxCell.colSpan || 1) > 1 || (ctxCell.rowSpan || 1) > 1;
        return [
          { label: 'Ligne au-dessus', run: () => insertTableRow(ctxCell, 'above') },
          { label: 'Ligne en dessous', run: () => insertTableRow(ctxCell, 'below') },
          { label: 'Colonne à gauche', run: () => insertTableCol(ctxCell, 'left') },
          { label: 'Colonne à droite', run: () => insertTableCol(ctxCell, 'right') },
          '---',
          ...(selCells.length >= 2 ? [{ label: `Fusionner (${selCells.length} cellules)`, run: () => mergeSelectedCells(tbl) }] : []),
          { label: 'Fusionner avec droite (colspan)', run: () => mergeAdjacentCell(ctxCell, 'right') },
          { label: 'Fusionner avec bas (rowspan)', run: () => mergeAdjacentCell(ctxCell, 'down') },
          ...(canSplit ? [{ label: 'Fractionner la cellule', run: () => splitTableCell(ctxCell) }] : []),
          { label: 'Équilibrer les colonnes', run: () => distributeTableColumns(tbl) },
          { label: tbl.tHead ? 'Désactiver ligne d’en-tête' : 'Activer ligne d’en-tête', run: () => toggleTableHeader(tbl) },
          '---',
          { label: 'Supprimer la ligne', danger: true, run: () => deleteTableRow(ctxCell) },
          { label: 'Supprimer la colonne', danger: true, run: () => deleteTableCol(ctxCell) },
          { label: 'Supprimer le tableau', danger: true, run: () => deleteWholeTable(tbl) },
          '---'
        ];
      })() : [];
      showContextMenu(e.clientX, e.clientY, [
        ...tableMenu,
        { label: 'Couper', kbd: 'Ctrl+X', run: () => document.execCommand('cut') },
        { label: 'Copier', kbd: 'Ctrl+C', run: () => document.execCommand('copy') },
        { label: 'Coller', kbd: 'Ctrl+V', run: async () => { try { const t = await navigator.clipboard.readText(); document.execCommand('insertText', false, t); } catch { document.execCommand('paste'); } } },
        '---',
        { label: 'Mettre en gras', kbd: 'Ctrl+B', run: () => document.execCommand('bold') },
        { label: 'Mettre en indice (x₂)', kbd: 'Ctrl+,', run: () => document.execCommand('subscript') },
        { label: 'Mettre en exposant (x²)', kbd: 'Ctrl+.', run: () => document.execCommand('superscript') },
        { label: 'MAJUSCULES / minuscules', run: () => toggleSelectionCase() },
        '---',
        { label: 'Insérer checklist', run: () => insertChecklistRow() },
        { label: 'Insérer encadré', run: () => insertCalloutBlock() },
        { label: 'Insérer une image', run: () => triggerImagePicker('write') },
        { label: 'Tout sélectionner', kbd: 'Ctrl+A', run: () => { if (ctxCodePre) selectCodeBlockAll(ctxCodePre); else document.execCommand('selectAll'); } }
      ]);
      return;
    }

    // 3. Inside Osmium Sheet cell
    const cellEl = e.target.closest('#sheetTable td[data-ref]');
    if (cellEl) {
      showContextMenu(e.clientX, e.clientY, window.OsmiumSheet.contextActions(cellEl.dataset.ref));
      return;
    }

    // 4. Inside Osmium Slide
    if (e.target.closest('#slideCanvas') || e.target.closest('#slideThumbs')) {
      showContextMenu(e.clientX, e.clientY, [
        { label: 'Nouvelle diapositive', run: () => document.getElementById('btnAddSlide').click() },
        { label: 'Dupliquer cette diapo', run: () => document.getElementById('btnDupSlide').click() },
        { label: 'Insérer une image', run: () => triggerImagePicker('slide') },
        { label: 'Présenter plein écran', run: () => document.getElementById('btnPresent').click() },
        '---',
        { label: 'Supprimer la diapo', danger: true, run: () => document.getElementById('btnDelSlide').click() }
      ]);
      return;
    }

    // 4b. Inside Osmium Draw canvas
    if (e.target.closest('#drawStage') && window.OsmiumDraw) {
      showContextMenu(e.clientX, e.clientY, window.OsmiumDraw.contextActions());
      return;
    }

    // 5. General fallback context menu
    showContextMenu(e.clientX, e.clientY, [
      { label: 'Palette rapide (Spotlight)', kbd: 'Ctrl+K', run: openSpotlight },
      { label: 'Nouveau dossier', run: () => openFolderModal('create') },
      '---',
      { label: 'Nouveau Osmium Write', run: () => createItem('write') },
      { label: 'Nouveau Osmium Sheet', run: () => createItem('sheet') },
      { label: 'Nouveau Osmium Slide', run: () => createItem('slide') },
      { label: 'Nouveau Osmium Draw', run: () => createItem('draw') },
      '---',
      { label: 'Ouvrir un fichier', kbd: 'Ctrl+O', run: () => postNative({ action: 'openFile' }) }
    ]);
  });

  function duplicateItem(id) {
    const orig = items.find(i => i.id === id);
    if (!orig) return;
    const copy = JSON.parse(JSON.stringify(orig));
    copy.id = `${orig.type[0]}_${Date.now()}`;
    copy.title = orig.title + ' (copie)';
    copy.updatedAt = Date.now();
    items.unshift(copy);
    persistNow();
    renderHub();
    showToast('Document dupliqué');
  }

  // --- Rename Modal ---
  const renameModal = document.getElementById('renameModal');
  const renameInput = document.getElementById('renameInput');
  function openRenameModal(id) {
    const it = items.find(i => i.id === id);
    if (!it) return;
    pendingRenameId = id;
    renameInput.value = it.title;
    renameModal.classList.remove('is-closing');
    renameModal.classList.add('open');
    renameInput.focus();
    renameInput.select();
  }
  document.getElementById('btnRenameCancel').addEventListener('click', () => closeOverlay(renameModal));
  document.getElementById('btnRenameConfirm').addEventListener('click', () => {
    const it = items.find(i => i.id === pendingRenameId);
    if (it && renameInput.value.trim()) {
      it.title = renameInput.value.trim();
      it.updatedAt = Date.now();
      persistNow();
      renderHub();
      showToast('Document renommé');
    }
    closeOverlay(renameModal);
  });
  renameInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); document.getElementById('btnRenameConfirm')?.click(); } });
  renameModal?.addEventListener('click', (e) => { if (e.target === renameModal) closeOverlay(renameModal); });

  // --- OSMIUM WRITE (True Multi-Page Sheets + Tab Indent + Page Rail) ---
  const writeEditor = document.getElementById('writeEditor');
  const writeViewport = document.getElementById('writeViewport');
  const writeTitle = document.getElementById('writeTitle');
  const writeSavePill = document.getElementById('writeSavePill');
  const findBar = document.getElementById('findBar');
  const symbolPopover = document.getElementById('symbolPopover');
  const slashMenu = document.getElementById('slashMenu');
  const imgFloatBar = document.getElementById('imgFloatBar');
  const tableFloatBar = document.getElementById('tableFloatBar');
  const tblResizeGuide = document.getElementById('tblResizeGuide');
  const pageRailItems = document.getElementById('pageRailItems');
  let spellcheckEnabled = true;
  let lastFocusedPage = null;
  let currentLineHeight = '1.15';
  let currentParaSpacing = '0pt';
  let slashActiveIdx = 0;

  const DEFAULT_PAGE_CFG = {
    fmt: 'a4', orient: 'portrait', splitDistinct: true, mTop: 20, mBottom: 20, mLeft: 22, mRight: 22,
    lineHeight: '1.15', paraSpacing: '0pt'
  };

  function normalizeParaSpacing(v) {
    if (v === '0.2em') return '4pt';
    if (v === '0.6em') return '8pt';
    if (v === '1.1em') return '12pt';
    return v || '0pt';
  }

  function getCurrentPageConfig(overrideCfg) {
    const stored = items.find(i => i.id === activeId)?.pageConfig || {};
    const merged = { ...DEFAULT_PAGE_CFG, ...stored, ...(overrideCfg || {}) };
    merged.lineHeight = merged.lineHeight || '1.15';
    merged.paraSpacing = normalizeParaSpacing(merged.paraSpacing);
    return merged;
  }

  function isSplitOrient(cfg) {
    return (cfg?.orient || getCurrentPageConfig().orient) === 'landscape-split';
  }

  function ensureParagraphSeparator() {
    try { document.execCommand('defaultParagraphSeparator', false, 'p'); } catch {}
  }

  function getPages() {
    return [...writeEditor.querySelectorAll('.osmium-page-inner')];
  }

  function getSheets() {
    return [...writeEditor.querySelectorAll('.osmium-page')];
  }

  function getSheetOfPage(page) {
    return page?.closest?.('.osmium-page') || page?.parentElement || null;
  }

  function getActivePage() {
    const active = document.activeElement?.closest?.('.osmium-page-inner');
    if (active && writeEditor.contains(active)) return active;
    if (lastFocusedPage && writeEditor.contains(lastFocusedPage)) return lastFocusedPage;
    return getPages()[0];
  }

  function focusWriteEditor() {
    ensureParagraphSeparator();
    const p = getActivePage();
    if (p) p.focus();
  }

  function placeCaretAtStart(el) {
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(true);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  }

  function stylePageEl(innerEl, cfg) {
    const sheetEl = getSheetOfPage(innerEl);
    if (!sheetEl) return;
    const c = getCurrentPageConfig(cfg);
    const split = c.orient === 'landscape-split';
    const distinct = split && c.splitDistinct !== false;
    sheetEl.classList.remove('fmt-a4', 'fmt-letter', 'fmt-wide', 'orient-landscape', 'orient-landscape-split', 'split-distinct');
    sheetEl.classList.add(`fmt-${c.fmt || 'a4'}`);
    if (c.orient === 'landscape') sheetEl.classList.add('orient-landscape');
    else if (split) {
      sheetEl.classList.add('orient-landscape-split');
      if (distinct) sheetEl.classList.add('split-distinct');
    }
    const padL = split ? Math.max(8, Math.round((c.mLeft ?? 22) * 0.65)) : (c.mLeft ?? 22);
    const padR = split ? Math.max(8, Math.round((c.mRight ?? 22) * 0.65)) : (c.mRight ?? 22);
    const padStr = `${c.mTop ?? 20}mm ${padR}mm ${c.mBottom ?? 20}mm ${padL}mm`;
    const halfCard = innerEl.closest('.osmium-half-card');
    if (split && halfCard) {
      sheetEl.style.padding = '0';
      if (distinct) {
        halfCard.style.padding = padStr;
      } else {
        const isRight = innerEl.dataset.half === 'right';
        const innerGap = Math.max(6, Math.round((isRight ? padL : padR) * 0.45));
        halfCard.style.padding = isRight
          ? `${c.mTop ?? 20}mm ${padR}mm ${c.mBottom ?? 20}mm ${innerGap}mm`
          : `${c.mTop ?? 20}mm ${innerGap}mm ${c.mBottom ?? 20}mm ${padL}mm`;
      }
    } else {
      sheetEl.style.padding = padStr;
      if (halfCard) halfCard.style.padding = '0';
    }
    innerEl.style.lineHeight = c.lineHeight || currentLineHeight || '1.15';
    innerEl.style.setProperty('--para-gap', c.paraSpacing || currentParaSpacing || '0pt');
    innerEl.spellcheck = spellcheckEnabled;
  }

  function createPageInner(html = '<p><br></p>', half = null) {
    const inner = document.createElement('div');
    inner.className = 'osmium-page-inner';
    inner.contentEditable = 'true';
    if (half) inner.dataset.half = half;
    inner.innerHTML = html || '<p><br></p>';
    return inner;
  }

  function createPageEl(html = '<p><br></p>', htmlRight = null, cfg = null) {
    const c = getCurrentPageConfig(cfg);
    const sheet = document.createElement('div');
    sheet.className = 'osmium-page';
    if (c.orient === 'landscape-split') {
      const leftCard = document.createElement('div');
      leftCard.className = 'osmium-half-card';
      const leftInner = createPageInner(html || '<p><br></p>', 'left');
      leftCard.appendChild(leftInner);

      const divider = document.createElement('div');
      divider.className = 'osmium-split-divider';
      divider.contentEditable = 'false';
      divider.setAttribute('aria-hidden', 'true');

      const rightCard = document.createElement('div');
      rightCard.className = 'osmium-half-card';
      const rightInner = createPageInner(htmlRight !== null ? htmlRight : '<p><br></p>', 'right');
      rightCard.appendChild(rightInner);

      sheet.appendChild(leftCard);
      sheet.appendChild(divider);
      sheet.appendChild(rightCard);
      stylePageEl(leftInner, c);
      stylePageEl(rightInner, c);
    } else {
      const inner = createPageInner(html || '<p><br></p>');
      sheet.appendChild(inner);
      stylePageEl(inner, c);
    }
    return sheet;
  }

  function getWriteHtml() {
    return getPages().map(p => {
      const dirty = p.querySelector('.osmium-multi-selected, .osmium-cell-selected, .ios-wiggle, .osmium-block-drop-before, .osmium-block-drop-after, .dragging');
      if (!dirty) return p.innerHTML;
      const clone = p.cloneNode(true);
      clone.querySelectorAll('.osmium-multi-selected, .osmium-cell-selected, .ios-wiggle, .osmium-block-drop-before, .osmium-block-drop-after, .dragging').forEach(el => {
        el.classList.remove('osmium-multi-selected', 'osmium-cell-selected', 'ios-wiggle', 'osmium-block-drop-before', 'osmium-block-drop-after', 'dragging');
        if (!el.matches('.osmium-def-chip, .osmium-tag, .osmium-attn-badge')) el.removeAttribute('draggable');
        if (el.getAttribute('class') === '') el.removeAttribute('class');
      });
      return clone.innerHTML;
    }).join('<div class="osmium-page-break"></div>');
  }

  function setWriteHtml(html, cfg = null) {
    const c = getCurrentPageConfig(cfg);
    const parts = String(html || '<p><br></p>').split(/<div[^>]*class="osmium-page-break"[^>]*>.*?<\/div>/i);
    writeEditor.innerHTML = '';
    if (c.orient === 'landscape-split') {
      const list = parts.length ? parts : ['<p><br></p>'];
      for (let i = 0; i < list.length; i += 2) {
        const left = sanitizeHtml(list[i] || '<p><br></p>');
        const right = sanitizeHtml((i + 1 < list.length ? list[i + 1] : '') || '<p><br></p>');
        writeEditor.appendChild(createPageEl(left, right, c));
      }
    } else {
      const cleanParts = [...parts];
      while (cleanParts.length > 1) {
        const tail = cleanParts[cleanParts.length - 1].replace(/<[^>]+>/g, '').trim();
        if (!tail && !/<(img|table|hr|pre|details)/i.test(cleanParts[cleanParts.length - 1])) cleanParts.pop();
        else break;
      }
      (cleanParts.length ? cleanParts : ['<p><br></p>']).forEach(part => {
        writeEditor.appendChild(createPageEl(sanitizeHtml(part || '<p><br></p>'), null, c));
      });
    }
    lastFocusedPage = getPages()[0] || null;
    if (typeof normalizeCalloutContent === 'function') {
      writeEditor.querySelectorAll('.osmium-callout').forEach(normalizeCalloutContent);
    }
    paginatePages();
    if (typeof hydrateCodeBlocks === 'function') hydrateCodeBlocks();
    if (typeof hydrateInlineChips === 'function') hydrateInlineChips();
    if (typeof hydrateTables === 'function') hydrateTables();
  }

  function wrapBareTextNodes(page) {
    for (const child of [...page.childNodes]) {
      if (child.nodeType === Node.TEXT_NODE && child.textContent.length > 0) {
        const p = document.createElement('p');
        child.replaceWith(p);
        p.appendChild(child);
      }
    }
  }

  function paginatePages() {
    let pages = getPages();
    if (!pages.length) {
      writeEditor.appendChild(createPageEl('<p><br></p>'));
      pages = getPages();
    }

    const sel = window.getSelection();
    const caretNode = sel && sel.rangeCount ? sel.getRangeAt(0).startContainer : null;

    for (let i = 0; i < pages.length; i++) {
      const page = pages[i];
      wrapBareTextNodes(page);
      let guard = 0;
      while (page.scrollHeight > page.clientHeight + 2 && guard++ < 60) {
        let nextPage = pages[i + 1];
        if (!nextPage) {
          const sheet = createPageEl('');
          nextPage = sheet.querySelector('.osmium-page-inner');
          nextPage.innerHTML = '';
          getSheetOfPage(page).after(sheet);
          pages = getPages();
        }
        const lastEl = page.lastElementChild;
        if (!lastEl) break;

        if (nextPage.children.length === 1 && !nextPage.textContent.trim() && !nextPage.querySelector('img,table,hr,pre,details')) {
          if (nextPage.firstElementChild?.tagName === 'P') nextPage.innerHTML = '';
        }

        if (page.children.length > 1) {
          const caretMoved = caretNode && (lastEl === caretNode || lastEl.contains(caretNode));
          nextPage.prepend(lastEl);
          if (caretMoved) {
            lastFocusedPage = nextPage;
            placeCaretAtStart(lastEl);
            getSheetOfPage(nextPage)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
          }
        } else if ((lastEl.tagName === 'P' || lastEl.tagName === 'DIV') && lastEl.textContent.trim().includes(' ')) {
          const words = lastEl.textContent.split(' ');
          const splitP = document.createElement('p');
          const tailWords = [];
          while (words.length > 1 && page.scrollHeight > page.clientHeight + 2) {
            tailWords.unshift(words.pop());
            lastEl.textContent = words.join(' ');
          }
          splitP.textContent = tailWords.join(' ');
          if (splitP.textContent) {
            nextPage.prepend(splitP);
            if (caretNode && page.contains(caretNode)) {
              lastFocusedPage = nextPage;
              placeCaretAtEnd(splitP);
              getSheetOfPage(nextPage)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
            }
          } else break;
        } else {
          break;
        }
      }
    }

    // Remove trailing empty sheets only if NOT currently focused
    const sheets = getSheets();
    for (let s = sheets.length - 1; s >= 1; s--) {
      const sheet = sheets[s];
      const inners = [...sheet.querySelectorAll('.osmium-page-inner')];
      if (inners.some(p => p === document.activeElement || p.contains(document.activeElement))) break;
      const allEmpty = inners.every(p => !p.textContent.trim() && !p.querySelector('img,table,hr,pre,details'));
      if (allEmpty) {
        if (inners.includes(lastFocusedPage)) lastFocusedPage = sheets[s - 1].querySelector('.osmium-page-inner');
        sheet.remove();
      } else {
        break;
      }
    }
    renderPageRail();
  }

  let manualRailLockUntil = 0;

  function setActivePageRailIdx(idx, total) {
    if (!pageRailItems) return;
    pageRailItems.querySelectorAll('.page-rail-item').forEach((el, i) => el.classList.toggle('active', i === idx));
    const pill = document.getElementById('pageCountPill');
    if (isSplitOrient()) {
      const half = getActivePage()?.dataset?.half === 'right' ? 'D' : 'G';
      pill.textContent = total <= 1 ? `Feuille 1 (${half})` : `Feuille ${idx + 1} / ${total} · ${half}`;
    } else {
      pill.textContent = total <= 1 ? 'Page 1' : `Page ${idx + 1} / ${total}`;
    }
  }

  function renderPageRail() {
    const sheets = getSheets();
    const railEl = document.getElementById('pageRail');
    if (!pageRailItems || !railEl) return;
    railEl.classList.toggle('hidden', sheets.length <= 1);
    const activeSheet = getCurrentVisiblePageIdx(sheets);

    if (sheets.length <= 1) {
      setActivePageRailIdx(0, 1);
      return;
    }

    if (pageRailItems.children.length === sheets.length) {
      setActivePageRailIdx(activeSheet, sheets.length);
      return;
    }

    pageRailItems.innerHTML = '';
    sheets.forEach((sheet, idx) => {
      const btn = document.createElement('button');
      btn.className = 'page-rail-item' + (idx === activeSheet ? ' active' : '');
      btn.title = isSplitOrient() ? `Feuille ${idx + 1} (G / D)` : `Page ${idx + 1}`;
      btn.innerHTML = `<span class="page-rail-label">${idx + 1}</span><span class="page-rail-tick"></span>`;
      btn.addEventListener('click', () => {
        manualRailLockUntil = Date.now() + 480;
        const firstInner = sheet.querySelector('.osmium-page-inner');
        lastFocusedPage = firstInner;
        setActivePageRailIdx(idx, sheets.length);
        sheet.scrollIntoView({ behavior: 'smooth', block: 'start' });
        if (firstInner) placeCaretAtStart(firstInner);
      });
      pageRailItems.appendChild(btn);
    });
    setActivePageRailIdx(activeSheet, sheets.length);
  }

  function getCurrentVisiblePageIdx(sheets = getSheets()) {
    if (!sheets.length) return 0;
    const focused = getSheetOfPage(document.activeElement?.closest?.('.osmium-page-inner'));
    if (Date.now() < manualRailLockUntil && focused) {
      const fIdx = sheets.indexOf(focused);
      if (fIdx >= 0) return fIdx;
    }
    if (writeViewport.scrollTop + writeViewport.clientHeight >= writeViewport.scrollHeight - 24) {
      return sheets.length - 1;
    }
    const vpRect = writeViewport.getBoundingClientRect();
    let bestIdx = 0;
    let bestOverlap = -1;
    sheets.forEach((sheet, idx) => {
      const r = sheet.getBoundingClientRect();
      const overlap = Math.max(0, Math.min(r.bottom, vpRect.bottom) - Math.max(r.top, vpRect.top));
      if (overlap > bestOverlap) {
        bestOverlap = overlap;
        bestIdx = idx;
      }
    });
    return bestIdx;
  }

  writeViewport.addEventListener('scroll', () => {
    if (typeof positionTableFloatBar === 'function' && activeTable) positionTableFloatBar();
    syncActiveOutlineItem();
    if (Date.now() < manualRailLockUntil) return;
    const sheets = getSheets();
    setActivePageRailIdx(getCurrentVisiblePageIdx(sheets), sheets.length);
  });

  writeEditor.addEventListener('focusin', (e) => {
    const p = e.target.closest('.osmium-page-inner');
    if (p) {
      ensureParagraphSeparator();
      lastFocusedPage = p;
      const sheets = getSheets();
      const idx = sheets.indexOf(getSheetOfPage(p));
      if (idx >= 0) setActivePageRailIdx(idx, sheets.length);
    }
  });

  function jumpToOrCreateNextPage() {
    const curPage = getActivePage();
    const pages = getPages();
    const idx = pages.indexOf(curPage);
    if (idx < pages.length - 1) {
      const next = pages[idx + 1];
      lastFocusedPage = next;
      getSheetOfPage(next)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      placeCaretAtStart(next);
      renderPageRail();
      return;
    }
    const sheet = createPageEl('<p><br></p>');
    getSheetOfPage(curPage)?.after(sheet);
    const newInner = sheet.querySelector('.osmium-page-inner');
    lastFocusedPage = newInner;
    sheet.scrollIntoView({ behavior: 'smooth', block: 'start' });
    placeCaretAtStart(newInner);
    renderPageRail();
    pushHistorySnapshot(true);
    const item = items.find(i => i.id === activeId);
    if (item) { item.content = getWriteHtml(); scheduleSave(); }
    playSound('switch');
  }

  // --- Multi-Directional Arrow Navigation Across Pages, Slash Nav, Checklist Enter & Tab ---
  function getSafeCaretRect(range) {
    const rects = range.getClientRects();
    if (rects.length) return rects[0];
    const el = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    return el ? el.getBoundingClientRect() : null;
  }

  function isCaretAtPageEdge(page, toStart) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    if (!page.contains(range.startContainer)) return false;
    const test = document.createRange();
    if (toStart) {
      test.setStart(page, 0);
      test.setEnd(range.startContainer, range.startOffset);
    } else {
      test.setStart(range.startContainer, range.startOffset);
      test.setEnd(page, page.childNodes.length);
    }
    return test.toString().replace(/\u200B/g, '').length === 0;
  }

  function isCaretOnVisualEdgeLine(page, isTop) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    const cRect = getSafeCaretRect(range);
    if (!cRect || cRect.height === 0) return isCaretAtPageEdge(page, isTop);

    const edgeEl = (isTop ? page.firstElementChild : page.lastElementChild) || page;
    const edgeRange = document.createRange();
    edgeRange.selectNodeContents(edgeEl);
    edgeRange.collapse(isTop);
    const eRect = getSafeCaretRect(edgeRange) || edgeEl.getBoundingClientRect();
    if (!eRect || eRect.height === 0) return isCaretAtPageEdge(page, isTop);
    return isTop ? (cRect.top <= eRect.top + 8) : (cRect.bottom >= eRect.bottom - 8);
  }

  function placeCaretAtVisualX(targetPage, clientX, fromTop) {
    targetPage.focus();
    const pRect = targetPage.getBoundingClientRect();
    const firstEl = fromTop ? targetPage.firstElementChild : targetPage.lastElementChild;
    const fRect = firstEl ? firstEl.getBoundingClientRect() : pRect;
    const targetY = fromTop ? Math.min(pRect.bottom - 6, fRect.top + 8) : Math.max(pRect.top + 6, fRect.bottom - 8);
    const targetX = Math.max(pRect.left + 4, Math.min(pRect.right - 4, clientX || (pRect.left + 20)));

    if (document.caretRangeFromPoint) {
      const r = document.caretRangeFromPoint(targetX, targetY);
      if (r && targetPage.contains(r.startContainer)) {
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
        getSheetOfPage(targetPage)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return;
      }
    }
    if (fromTop) placeCaretAtStart(targetPage);
    else placeCaretAtEnd(targetPage);
    getSheetOfPage(targetPage)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function moveSlashSelection(delta) {
    const itemsEls = [...slashMenu.querySelectorAll('.slash-item')];
    if (!itemsEls.length) return;
    slashActiveIdx = (slashActiveIdx + delta + itemsEls.length) % itemsEls.length;
    itemsEls.forEach((el, i) => el.classList.toggle('active', i === slashActiveIdx));
    itemsEls[slashActiveIdx]?.scrollIntoView({ block: 'nearest' });
  }

  function isBlankEditorBlock(el) {
    return !!(el && ['P', 'DIV', 'H1', 'H2', 'H3'].includes(el.tagName)
      && !el.className
      && !el.textContent.trim()
      && !el.querySelector('img,table,hr,pre,details,.osmium-def-chip,.osmium-tag,.osmium-attn-badge'));
  }

  function isSpecialBlockEl(el) {
    return !!(el && (el.classList?.contains('osmium-code-wrap')
      || el.classList?.contains('osmium-callout')
      || el.classList?.contains('osmium-toggle')
      || el.classList?.contains('osmium-def-card')
      || el.classList?.contains('osmium-cols-2')
      || el.classList?.contains('osmium-formula-box')
      || el.classList?.contains('osmium-toc')
      || ['PRE', 'TABLE', 'HR'].includes(el.tagName)));
  }

  function firstEditableLeaf(node) {
    let cur = node;
    while (cur && cur.nodeType === 1) {
      if (cur.getAttribute?.('contenteditable') === 'false') return null;
      if (!cur.firstChild) break;
      cur = cur.firstChild;
    }
    return cur;
  }

  function placeCaretBeforeMovedNode(node, fallbackParent) {
    const sel = window.getSelection();
    if (!sel) return;
    const r = document.createRange();
    if (node) {
      const leaf = firstEditableLeaf(node);
      if (leaf && leaf.nodeType === Node.TEXT_NODE) {
        if (leaf.nodeValue.startsWith('\u200B')) leaf.nodeValue = leaf.nodeValue.replace(/^\u200B+/, '');
        r.setStart(leaf, 0);
      } else if (leaf && leaf.nodeType === 1 && !['BR', 'IMG', 'HR'].includes(leaf.tagName)) {
        r.setStart(leaf, 0);
      } else {
        r.setStartBefore(node);
      }
    } else if (fallbackParent) {
      let last = fallbackParent.lastChild;
      if (isInlineChipEl(last)) {
        last = document.createTextNode('\u00A0');
        fallbackParent.appendChild(last);
      }
      if (last && last.nodeType === Node.TEXT_NODE) {
        r.setStart(last, last.length);
      } else {
        r.selectNodeContents(fallbackParent);
        r.collapse(false);
        sel.removeAllRanges();
        sel.addRange(r);
        return;
      }
    }
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function findPrecedingBrInBlock(blk, startContainer, startOffset) {
    if (startContainer.nodeType === Node.TEXT_NODE) {
      if (startContainer.nodeValue.slice(0, startOffset).replace(/\u200B/g, '').length > 0) return null;
    } else if (startOffset > 0) {
      for (let i = startOffset - 1; i >= 0; i--) {
        const ch = startContainer.childNodes[i];
        if (ch?.nodeName === 'BR') return { br: ch, caretTarget: startContainer.childNodes[startOffset] || null };
        if (ch && (ch.nodeType !== Node.TEXT_NODE || ch.nodeValue.replace(/\u200B/g, '').length > 0)) return null;
      }
      return null;
    }
    let cur = startContainer;
    while (cur && cur !== blk) {
      let prev = cur.previousSibling;
      while (prev && prev.nodeType === Node.TEXT_NODE && !prev.nodeValue.replace(/\u200B/g, '')) {
        prev = prev.previousSibling;
      }
      if (prev) {
        if (prev.nodeName === 'BR') return { br: prev, caretTarget: cur };
        return null;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  function handleChipAwareBackspace(e, page, pages, idx) {
    if (e.ctrlKey || e.altKey || e.shiftKey) return false;
    const sel = window.getSelection();
    if (!sel || !sel.isCollapsed || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    const anchorEl = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    const blk = anchorEl?.closest?.('p, div:not([class]), h1, h2, h3, li');
    if (!blk || !page || !page.contains(blk)) return false;

    const CHIP_SEL = '.osmium-def-chip, .osmium-tag, .osmium-attn-badge';
    const brHit = findPrecedingBrInBlock(blk, range.startContainer, range.startOffset);
    if (brHit && blk.querySelector(CHIP_SEL)) {
      e.preventDefault();
      let beforeBr = brHit.br.previousSibling;
      while (beforeBr && beforeBr.nodeType === Node.TEXT_NODE && !beforeBr.nodeValue.replace(/\u200B/g, '')) {
        const drop = beforeBr;
        beforeBr = beforeBr.previousSibling;
        drop.remove();
      }
      brHit.br.remove();
      const target = brHit.caretTarget && brHit.caretTarget.isConnected ? brHit.caretTarget : null;
      if (isInlineChipEl(beforeBr) && target) {
        const txtStart = (target.textContent || '').replace(/^\u200B+/, '');
        if (txtStart && !/^[\s\u00A0]/.test(txtStart)) {
          beforeBr.after(document.createTextNode('\u00A0'));
        }
      }
      placeCaretBeforeMovedNode(target, blk);
      hydrateInlineChips();
      paginatePages();
      pushHistorySnapshot(true);
      writeEditor.dispatchEvent(new Event('input'));
      playSound('tap');
      return true;
    }

    const preRange = document.createRange();
    preRange.setStart(blk, 0);
    preRange.setEnd(range.startContainer, range.startOffset);
    const atBlockStart = !preRange.toString().replace(/[\u200B\n]/g, '') && !preRange.cloneContents().querySelector('img,' + CHIP_SEL);
    if (!atBlockStart) return false;

    let targetPrev = blk.previousElementSibling;
    if ((!targetPrev || !page.contains(targetPrev)) && idx > 0) {
      targetPrev = pages[idx - 1]?.lastElementChild || null;
    }
    if (!targetPrev) return false;
    if (isInlineChipEl(targetPrev)) {
      const wrapP = document.createElement('p');
      targetPrev.replaceWith(wrapP);
      wrapP.appendChild(targetPrev);
      targetPrev = wrapP;
    }
    if (!['P', 'DIV', 'H1', 'H2', 'H3', 'LI'].includes(targetPrev.tagName) || targetPrev.className) return false;
    const involvesChip = !!(targetPrev.querySelector(CHIP_SEL) || blk.querySelector(CHIP_SEL));
    if (!involvesChip) return false;

    e.preventDefault();
    while (targetPrev.lastChild && targetPrev.lastChild.nodeType === Node.TEXT_NODE && !targetPrev.lastChild.nodeValue.replace(/\u200B/g, '')) {
      targetPrev.lastChild.remove();
    }
    if (targetPrev.lastChild?.nodeName === 'BR') targetPrev.lastChild.remove();

    while (blk.lastChild && blk.lastChild.nodeType === Node.TEXT_NODE && !blk.lastChild.nodeValue.replace(/\u200B/g, '')) {
      blk.lastChild.remove();
    }
    if (blk.lastChild?.nodeName === 'BR' && blk.childNodes.length > 1) blk.lastChild.remove();

    const blkHasContent = !!(blk.textContent.replace(/[\u200B\n]/g, '') || blk.querySelector('img,' + CHIP_SEL));
    if (!blkHasContent) {
      blk.remove();
      placeCaretBeforeMovedNode(null, targetPrev);
    } else {
      while (blk.firstChild && blk.firstChild.nodeType === Node.TEXT_NODE && !blk.firstChild.nodeValue.replace(/\u200B/g, '')) {
        blk.firstChild.remove();
      }
      const firstMoved = blk.firstChild;
      if (firstMoved && isInlineChipEl(targetPrev.lastChild)) {
        const startText = (firstMoved.textContent || '').replace(/^\u200B+/, '');
        if (!/^[\s\u00A0]/.test(startText)) {
          targetPrev.appendChild(document.createTextNode('\u00A0'));
        }
      }
      while (blk.firstChild) targetPrev.appendChild(blk.firstChild);
      blk.remove();
      placeCaretBeforeMovedNode(firstMoved, targetPrev);
    }

    lastFocusedPage = getPages().find(p => p.contains(targetPrev)) || page;
    hydrateInlineChips();
    paginatePages();
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
    playSound('tap');
    return true;
  }

  writeEditor.addEventListener('keydown', (e) => {
    // 1. Slash Menu Keyboard Navigation (↑ / ↓ / Enter / Tab)
    if (slashMenu.classList.contains('open')) {
      if (e.key === 'ArrowDown') { e.preventDefault(); moveSlashSelection(1); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); moveSlashSelection(-1); return; }
      if (e.key === 'Enter' || e.key === 'Tab') {
        const itemsEls = slashMenu.querySelectorAll('.slash-item');
        if (itemsEls[slashActiveIdx]) {
          e.preventDefault();
          itemsEls[slashActiveIdx].click();
          return;
        }
      }
    }

    // 1b. Code Block Editing UX (Ctrl+A scoped, Enter = newline, Shift+Enter = exit block, Tab = 2 spaces)
    const inCodePre = e.target.closest?.('.osmium-code-pre') || window.getSelection()?.anchorNode?.parentElement?.closest?.('.osmium-code-pre');
    if (inCodePre) {
      if (e.ctrlKey && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        e.stopPropagation();
        selectCodeBlockAll(inCodePre);
        return;
      }
      if (e.key === 'Enter' && e.shiftKey) {
        e.preventDefault();
        const wrap = inCodePre.closest('.osmium-code-wrap') || inCodePre;
        let next = wrap.nextElementSibling;
        if (!next || !['P', 'DIV', 'H1', 'H2', 'H3'].includes(next.tagName)) {
          next = document.createElement('p');
          next.innerHTML = '<br>';
          wrap.after(next);
        }
        placeCaretAtStart(next);
        writeEditor.dispatchEvent(new Event('input'));
        return;
      }
      if (e.key === 'Enter' && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        document.execCommand('insertText', false, '\n');
        highlightCodeBlock(inCodePre);
        writeEditor.dispatchEvent(new Event('input'));
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        document.execCommand('insertText', false, '  ');
        highlightCodeBlock(inCodePre);
        pushHistorySnapshot(true);
        writeEditor.dispatchEvent(new Event('input'));
        return;
      }
      if (e.key === 'Backspace') {
        const sel = window.getSelection();
        if (sel && sel.isCollapsed && measureCodeCaret(inCodePre) === 0) {
          e.preventDefault();
          const wrap = inCodePre.closest('.osmium-code-wrap') || inCodePre;
          const prev = wrap.previousElementSibling;
          if (isBlankEditorBlock(prev)) {
            prev.remove();
            paginatePages();
            pushHistorySnapshot(true);
            writeEditor.dispatchEvent(new Event('input'));
          } else if (!extractCodeText(inCodePre).trim()) {
            const next = wrap.nextElementSibling;
            wrap.remove();
            if (prev) placeCaretAtEnd(prev);
            else if (next) placeCaretAtStart(next);
            paginatePages();
            pushHistorySnapshot(true);
            writeEditor.dispatchEvent(new Event('input'));
          } else if (prev) {
            placeCaretAtEnd(prev);
          }
        }
        return;
      }
    }

    // 1c. Attention / Callout Box Editing UX (Enter at end exits cleanly, Shift+Enter = newline inside, Backspace at start unwraps)
    const inCallout = e.target.closest?.('.osmium-callout') || window.getSelection()?.anchorNode?.parentElement?.closest?.('.osmium-callout');
    if (inCallout) {
      const sel = window.getSelection();
      if (e.key === 'Enter' && !e.ctrlKey && !e.altKey && sel && sel.rangeCount) {
        e.preventDefault();
        const range = sel.getRangeAt(0);
        const afterRange = document.createRange();
        afterRange.setStart(range.endContainer, range.endOffset);
        afterRange.setEnd(inCallout, inCallout.childNodes.length);
        const tailHasContent = !!(afterRange.toString().replace(/[\s\u00A0\u200B\n]/g, '') || afterRange.cloneContents().querySelector('img,.osmium-def-chip,.osmium-tag,.osmium-attn-badge'));
        if (!e.shiftKey && !tailHasContent) {
          let next = inCallout.nextElementSibling;
          if (!next || !['P', 'DIV', 'H1', 'H2', 'H3'].includes(next.tagName) || next.className) {
            next = document.createElement('p');
            next.innerHTML = '<br>';
            inCallout.after(next);
          }
          placeCaretAtStart(next);
        } else {
          range.deleteContents();
          const br = document.createElement('br');
          range.insertNode(br);
          if (!br.nextSibling || (br.nextSibling.nodeType === Node.TEXT_NODE && !br.nextSibling.nodeValue && !br.nextSibling.nextSibling)) {
            const sentinel = document.createElement('br');
            br.after(sentinel);
          }
          const nr = document.createRange();
          nr.setStartAfter(br);
          nr.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nr);
        }
        paginatePages();
        pushHistorySnapshot(true);
        writeEditor.dispatchEvent(new Event('input'));
        return;
      }
      if (e.key === 'Backspace' && !e.ctrlKey && !e.altKey && !e.shiftKey && sel && sel.isCollapsed && sel.rangeCount) {
        const range = sel.getRangeAt(0);
        const titleEl = inCallout.querySelector('.osmium-callout-title');
        const startIdx = titleEl ? [...inCallout.childNodes].indexOf(titleEl) + 1 : 0;
        const preRange = document.createRange();
        preRange.setStart(inCallout, startIdx);
        preRange.setEnd(range.startContainer, range.startOffset);
        const atCalloutStart = !preRange.toString().replace(/[\u200B\n]/g, '') && !preRange.cloneContents().querySelector('img,.osmium-def-chip,.osmium-tag,.osmium-attn-badge');
        if (atCalloutStart) {
          e.preventDefault();
          const p = document.createElement('p');
          [...inCallout.childNodes].forEach(ch => { if (ch !== titleEl) p.appendChild(ch); });
          if (!p.textContent.replace(/[\u200B\n]/g, '').trim() && !p.querySelector('img,.osmium-def-chip,.osmium-tag,.osmium-attn-badge')) {
            p.innerHTML = '<br>';
          }
          inCallout.replaceWith(p);
          placeCaretAtStart(p);
          paginatePages();
          pushHistorySnapshot(true);
          writeEditor.dispatchEvent(new Event('input'));
          playSound('tap');
          return;
        }
      }
    }

    // 2. Ctrl+Enter -> Create / Jump to Next Page
    if (e.ctrlKey && e.key === 'Enter') {
      e.preventDefault();
      jumpToOrCreateNextPage();
      return;
    }

    // 2b. Table multi-cell clear + ArrowDown exit from bottom row
    if ((e.key === 'Delete' || e.key === 'Backspace') && activeTable) {
      const multiCells = getSelectedTableCells(activeTable);
      if (multiCells.length >= 2) {
        e.preventDefault();
        multiCells.forEach(c => { c.innerHTML = '<br>'; });
        placeCaretAtStart(multiCells[0]);
        clearTableCellSelection(activeTable);
        onTableMutated(activeTable);
        return;
      }
    }
    if (e.key === 'ArrowDown' && !e.shiftKey && !e.altKey && !e.ctrlKey) {
      const sel = window.getSelection();
      const anchorEl = sel?.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
      const cell = anchorEl?.closest?.('td, th');
      if (cell && isCaretAtLastVisualLine(cell, sel)) {
        const tbl = cell.closest('table');
        const grid = buildTableGrid(tbl);
        const info = grid.cells.get(cell);
        if (info && info.r + info.rs >= grid.numRows) {
          e.preventDefault();
          const next = ensureTrailingParagraphAfter(tbl);
          placeCaretAtStart(next);
          hideTableFloatBar();
          return;
        }
      }
    }

    // 3. Interactive Checklist Enter behavior
    if (e.key === 'Enter' && !e.shiftKey) {
      const sel = window.getSelection();
      const node = sel?.anchorNode;
      const checkRow = node && (node.nodeType === 1 ? node : node.parentElement)?.closest('.osmium-check-row');
      if (checkRow) {
        e.preventDefault();
        const txt = checkRow.querySelector('.osmium-check-text')?.textContent.trim() || '';
        if (!txt) {
          const p = document.createElement('p');
          p.innerHTML = '<br>';
          checkRow.replaceWith(p);
          placeCaretAtStart(p);
        } else {
          const nextRow = document.createElement('div');
          nextRow.className = 'osmium-check-row';
          nextRow.innerHTML = '<span class="osmium-check-box" contenteditable="false"></span><span class="osmium-check-text"><br></span>';
          checkRow.after(nextRow);
          placeCaretAtStart(nextRow.querySelector('.osmium-check-text'));
        }
        pushHistorySnapshot(true);
        writeEditor.dispatchEvent(new Event('input'));
        return;
      }
      if (sel && sel.isCollapsed && node?.nodeType === Node.TEXT_NODE) {
        const curRange = sel.getRangeAt(0);
        if (convertTripleDashToHr(node, curRange.startOffset)) {
          e.preventDefault();
          paginatePages();
          updateWriteMetrics();
          pushHistorySnapshot(true);
          writeEditor.dispatchEvent(new Event('input'));
          playSound('script');
          return;
        }
      }
    }

    // 4. Multi-directional Arrow Navigation Across Pages
    if (!e.ctrlKey && !e.altKey && !e.shiftKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
      const page = getActivePage();
      const pages = getPages();
      const idx = pages.indexOf(page);
      if (idx < 0) return;

      if (e.key === 'ArrowLeft' && idx > 0 && isCaretAtPageEdge(page, true)) {
        e.preventDefault();
        const prev = pages[idx - 1];
        lastFocusedPage = prev;
        placeCaretAtEnd(prev);
        getSheetOfPage(prev)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return;
      }
      if (e.key === 'ArrowRight' && idx < pages.length - 1 && isCaretAtPageEdge(page, false)) {
        e.preventDefault();
        const next = pages[idx + 1];
        lastFocusedPage = next;
        placeCaretAtStart(next);
        getSheetOfPage(next)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        return;
      }
      if (e.key === 'ArrowUp' && idx > 0 && isCaretOnVisualEdgeLine(page, true)) {
        e.preventDefault();
        const sel = window.getSelection();
        const rect = sel?.rangeCount ? getSafeCaretRect(sel.getRangeAt(0)) : null;
        const prev = pages[idx - 1];
        lastFocusedPage = prev;
        placeCaretAtVisualX(prev, rect?.left, false);
        return;
      }
      if (e.key === 'ArrowDown' && idx < pages.length - 1 && isCaretOnVisualEdgeLine(page, false)) {
        e.preventDefault();
        const sel = window.getSelection();
        const rect = sel?.rangeCount ? getSafeCaretRect(sel.getRangeAt(0)) : null;
        const next = pages[idx + 1];
        lastFocusedPage = next;
        placeCaretAtVisualX(next, rect?.left, true);
        return;
      }
    }

    // 5. Tab / Shift+Tab navigation (Table cells) & indentation
    if (e.key === 'Tab') {
      e.preventDefault();
      const sel = window.getSelection();
      const node = sel?.anchorNode;
      const anchorEl = node ? (node.nodeType === 1 ? node : node.parentElement) : null;
      const inCell = anchorEl?.closest?.('td, th');
      if (inCell) {
        navigateTableCell(inCell, e.shiftKey ? -1 : 1);
        return;
      }
      const inList = anchorEl?.closest('li');
      if (inList) {
        document.execCommand(e.shiftKey ? 'outdent' : 'indent', false, null);
      } else if (e.shiftKey) {
        document.execCommand('outdent', false, null);
      } else {
        document.execCommand('insertHTML', false, '&nbsp;&nbsp;&nbsp;&nbsp;');
      }
      pushHistorySnapshot(true);
      writeEditor.dispatchEvent(new Event('input'));
    } else if (e.key === 'Delete') {
      const sel = window.getSelection();
      const page = getActivePage();
      const node = sel?.anchorNode;
      const anchorEl = node ? (node.nodeType === 1 ? node : node.parentElement) : null;
      const blk = anchorEl?.closest?.('p, div:not([class]), h1, h2, h3');
      if (blk && page && page.contains(blk) && isBlankEditorBlock(blk) && isSpecialBlockEl(blk.nextElementSibling)) {
        e.preventDefault();
        const nxt = blk.nextElementSibling;
        const prev = blk.previousElementSibling;
        blk.remove();
        const targetEl = nxt.querySelector?.('.osmium-code-pre') || nxt;
        if (targetEl && !prev) placeCaretAtStart(targetEl);
        else if (nxt.querySelector?.('.osmium-code-pre')) placeCaretAtStart(nxt.querySelector('.osmium-code-pre'));
        else if (prev) placeCaretAtEnd(prev);
        paginatePages();
        pushHistorySnapshot(true);
        writeEditor.dispatchEvent(new Event('input'));
      }
    } else if (e.key === 'Backspace') {
      const page = getActivePage();
      const pages = getPages();
      const idx = pages.indexOf(page);
      const sel = window.getSelection();
      const anchorEl = sel?.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
      const blk = anchorEl?.closest?.('p, div:not([class]), h1, h2, h3');
      if (blk && page && page.contains(blk) && !blk.previousElementSibling && isBlankEditorBlock(blk) && isSpecialBlockEl(blk.nextElementSibling)) {
        e.preventDefault();
        const nxt = blk.nextElementSibling;
        blk.remove();
        const targetEl = nxt.querySelector?.('.osmium-code-pre') || nxt;
        if (targetEl) placeCaretAtStart(targetEl);
        paginatePages();
        pushHistorySnapshot(true);
        writeEditor.dispatchEvent(new Event('input'));
        return;
      }
      if (handleChipAwareBackspace(e, page, pages, idx)) return;
      if (blk && page && page.contains(blk) && sel?.isCollapsed && blk.previousElementSibling?.tagName === 'HR') {
        const preRange = document.createRange();
        preRange.setStart(blk, 0);
        preRange.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
        if (!preRange.toString().replace(/[\u200B\n]/g, '') && !preRange.cloneContents().querySelector('img,.osmium-def-chip,.osmium-tag,.osmium-attn-badge')) {
          e.preventDefault();
          blk.previousElementSibling.remove();
          placeCaretAtStart(blk);
          paginatePages();
          pushHistorySnapshot(true);
          writeEditor.dispatchEvent(new Event('input'));
          playSound('tap');
          return;
        }
      }
      if (idx > 0 && !page.textContent.trim() && !page.querySelector('img,table,hr,pre,details')) {
        e.preventDefault();
        const prev = pages[idx - 1];
        const curSheet = getSheetOfPage(page);
        const sameSheet = curSheet && curSheet === getSheetOfPage(prev);
        if (!sameSheet && curSheet) {
          const inners = [...curSheet.querySelectorAll('.osmium-page-inner')];
          if (inners.every(p => !p.textContent.trim() && !p.querySelector('img,table,hr,pre,details'))) {
            curSheet.remove();
          }
        } else if (!page.children.length) {
          page.innerHTML = '<p><br></p>';
        }
        lastFocusedPage = prev;
        placeCaretAtEnd(prev);
        getSheetOfPage(prev)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        renderPageRail();
        writeEditor.dispatchEvent(new Event('input'));
      } else if (idx > 0 && isCaretAtPageEdge(page, true)) {
        e.preventDefault();
        const prev = pages[idx - 1];
        const firstBlock = page.firstElementChild;
        if (firstBlock && prev.scrollHeight + 24 <= prev.clientHeight) {
          prev.appendChild(firstBlock);
          if (!page.children.length) page.innerHTML = '<p><br></p>';
          lastFocusedPage = prev;
          placeCaretAtStart(firstBlock);
          paginatePages();
          writeEditor.dispatchEvent(new Event('input'));
        } else {
          lastFocusedPage = prev;
          placeCaretAtEnd(prev);
          getSheetOfPage(prev)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      }
    }
  });

  const SYMBOLS = ['₀','₁','₂','₃','₄','₅','₆','₇','₈','₉','⁰','¹','²','³','⁴','⁵','α','β','γ','δ','π','Σ','√','∫','∞','≈','≠','≤','≥','→','±','°'];
  const symbolGrid = document.getElementById('symbolGrid');
  SYMBOLS.forEach(sym => {
    const b = document.createElement('button');
    b.className = 'sym-btn tactile';
    b.textContent = sym;
    b.addEventListener('click', () => {
      focusWriteEditor();
      document.execCommand('insertText', false, sym);
      symbolPopover.classList.remove('open');
      playSound('script');
    });
    symbolGrid.appendChild(b);
  });

  document.getElementById('btnSymbols').addEventListener('click', (e) => {
    e.stopPropagation();
    if (symbolPopover.classList.contains('open') && !symbolPopover.classList.contains('is-closing')) {
      closeOverlay(symbolPopover);
    } else {
      symbolPopover.classList.remove('is-closing');
      symbolPopover.classList.add('open');
      window.OsmiumLiquid?.setOriginFromTrigger?.(symbolPopover, e.currentTarget);
    }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#symbolPopover') && !e.target.closest('#btnSymbols')) closeOverlay(symbolPopover);
    if (!e.target.closest('#slashMenu')) closeOverlay(slashMenu);
  });

  // --- Cursor-Preserving Word-Grouped Undo / Redo Stack ---
  let undoStack = [];
  let redoStack = [];
  let undoPauseTimer = null;

  function getCaretPosInfo() {
    const page = getActivePage();
    const pages = getPages();
    const pageIdx = Math.max(0, pages.indexOf(page));
    let charOffset = 0;
    const sel = window.getSelection();
    if (page && sel && sel.rangeCount && page.contains(sel.getRangeAt(0).startContainer)) {
      const r = document.createRange();
      r.setStart(page, 0);
      r.setEnd(sel.getRangeAt(0).startContainer, sel.getRangeAt(0).startOffset);
      charOffset = r.toString().length;
    }
    return { pageIdx, charOffset };
  }

  function restoreCaretPosInfo(info) {
    const pages = getPages();
    const page = pages[Math.min(info?.pageIdx ?? 0, Math.max(0, pages.length - 1))];
    if (!page) return;
    lastFocusedPage = page;
    page.focus();
    let remaining = info?.charOffset ?? 0;
    const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (remaining <= node.length) {
        const r = document.createRange();
        r.setStart(node, remaining);
        r.collapse(true);
        const s = window.getSelection();
        s.removeAllRanges();
        s.addRange(r);
        return;
      }
      remaining -= node.length;
    }
    placeCaretAtEnd(page);
  }

  function resetHistory(initialHtml) {
    undoStack = [{ html: initialHtml, pos: { pageIdx: 0, charOffset: 0 } }];
    redoStack = [];
  }

  function pushHistorySnapshot(force = false) {
    const html = getWriteHtml();
    if (undoStack.length && undoStack[undoStack.length - 1].html === html) return;
    if (!force && undoStack.length) {
      clearTimeout(undoPauseTimer);
      undoPauseTimer = setTimeout(() => {
        const cur = getWriteHtml();
        if (!undoStack.length || undoStack[undoStack.length - 1].html !== cur) {
          undoStack.push({ html: cur, pos: getCaretPosInfo() });
          if (undoStack.length > 80) undoStack.shift();
          redoStack = [];
        }
      }, 650);
      return;
    }
    clearTimeout(undoPauseTimer);
    undoStack.push({ html, pos: getCaretPosInfo() });
    if (undoStack.length > 80) undoStack.shift();
    redoStack = [];
  }

  function performUndo() {
    clearTimeout(undoPauseTimer);
    const cur = getWriteHtml();
    if (undoStack.length && undoStack[undoStack.length - 1].html !== cur) {
      undoStack.push({ html: cur, pos: getCaretPosInfo() });
    }
    if (undoStack.length <= 1) return;
    const popped = undoStack.pop();
    redoStack.push(popped);
    const prev = undoStack[undoStack.length - 1];
    setWriteHtml(prev.html);
    restoreCaretPosInfo(prev.pos);
    syncWriteAfterHistory();
    playSound('tap');
  }

  function performRedo() {
    if (!redoStack.length) return;
    const next = redoStack.pop();
    undoStack.push(next);
    setWriteHtml(next.html);
    restoreCaretPosInfo(next.pos);
    syncWriteAfterHistory();
    playSound('tap');
  }

  function placeCaretAtEnd(el) {
    el.focus();
    const r = document.createRange();
    r.selectNodeContents(el);
    r.collapse(false);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
  }

  function syncWriteAfterHistory() {
    updateWriteMetrics();
    updateWriteToolbarState();
    const item = items.find(i => i.id === activeId);
    if (item) {
      item.content = getWriteHtml();
      item.updatedAt = Date.now();
      scheduleSave(() => { writeSavePill.textContent = 'Enregistré'; });
    }
  }

  function openWrite(item) {
    writeTitle.value = item.title;
    const cfg = { ...DEFAULT_PAGE_CFG, ...(item.pageConfig || {}) };
    cfg.lineHeight = cfg.lineHeight || '1.15';
    cfg.paraSpacing = normalizeParaSpacing(cfg.paraSpacing);
    currentLineHeight = cfg.lineHeight;
    currentParaSpacing = cfg.paraSpacing;
    document.getElementById('lineHeightSelect').value = currentLineHeight;
    document.getElementById('paraSpacingSelect').value = currentParaSpacing;
    const layoutSel = document.getElementById('pageLayoutSelect');
    if (layoutSel) layoutSel.value = cfg.orient || 'portrait';
    setWriteHtml(item.content || '<p><br></p>', cfg);
    resetHistory(getWriteHtml());
    applyPageConfig(cfg);
    updateWriteMetrics();
    renderWriteOutline();
    syncWriteOutlineUi();
    syncTypewriterUi();
    switchView('write');
    ensureParagraphSeparator();
    updateTypewriterFocus();
  }

  function syncSidebarTitle(id, title) {
    const el = document.querySelector(`.mini-doc[data-doc-id="${id}"] .mini-doc-title`);
    if (el) el.textContent = title;
  }

  writeTitle.addEventListener('input', () => {
    const item = items.find(i => i.id === activeId);
    if (!item) return;
    item.title = writeTitle.value.trim() || 'Document sans titre';
    item.updatedAt = Date.now();
    syncSidebarTitle(item.id, item.title);
    postNative({ action: 'setTitle', title: `${item.title} — Osmium` });
    writeSavePill.textContent = 'Enregistrement...';
    scheduleSave(() => { writeSavePill.textContent = 'Enregistré'; });
  });

  // Paste handler: supports pasted screenshots/images, plain text inside code blocks, AND sanitized HTML
  writeEditor.addEventListener('paste', (e) => {
    const imgItem = [...(e.clipboardData?.items || [])].find(it => it.type.startsWith('image/'));
    if (imgItem) {
      e.preventDefault();
      insertImageIntoTarget(imgItem.getAsFile(), 'write');
      return;
    }
    const inCodePre = e.target.closest?.('.osmium-code-pre, pre:not(.osmium-ascii)');
    if (inCodePre) {
      e.preventDefault();
      const plain = (e.clipboardData?.getData('text/plain') || '').replace(/\r\n?/g, '\n');
      document.execCommand('insertText', false, plain);
      highlightCodeBlock(inCodePre);
      pushHistorySnapshot(true);
      writeEditor.dispatchEvent(new Event('input'));
      return;
    }
    const html = e.clipboardData?.getData('text/html');
    if (html) {
      e.preventDefault();
      document.execCommand('insertHTML', false, sanitizeHtml(html));
      hydrateInlineChips();
    }
  });

  // Click handler for interactive checklists, tags, definition pills, TOC & image floating bar
  writeEditor.addEventListener('click', (e) => {
    if (e.target.classList.contains('osmium-check-box')) {
      const row = e.target.closest('.osmium-check-row');
      if (row) {
        row.classList.toggle('done');
        e.target.textContent = row.classList.contains('done') ? '✓' : '';
        playSound('script');
        writeEditor.dispatchEvent(new Event('input'));
      }
      return;
    }

    if (e.target.classList.contains('osmium-tag')) {
      const colors = ['iris', 'green', 'blue', 'amber', 'red'];
      const cur = e.target.getAttribute('data-color') || 'iris';
      const next = colors[(colors.indexOf(cur) + 1) % colors.length];
      e.target.setAttribute('data-color', next);
      playSound('script');
      writeEditor.dispatchEvent(new Event('input'));
      return;
    }

    if (e.target.classList.contains('osmium-def-pill')) {
      const labels = ['Définition', 'Théorème', 'Exemple', 'Formule', 'Important'];
      const cur = e.target.textContent.trim();
      e.target.textContent = labels[(labels.indexOf(cur) + 1) % labels.length];
      playSound('script');
      writeEditor.dispatchEvent(new Event('input'));
      return;
    }

    if (e.target.classList.contains('osmium-toc-item')) {
      const idx = parseInt(e.target.getAttribute('data-hidx'), 10);
      const headings = writeEditor.querySelectorAll('h1, h2, h3');
      if (headings[idx]) headings[idx].scrollIntoView({ behavior: 'smooth', block: 'start' });
      return;
    }

    const copyBtn = e.target.closest('.osmium-code-copy');
    if (copyBtn) {
      const wrap = copyBtn.closest('.osmium-code-wrap');
      const pre = wrap?.querySelector('.osmium-code-pre');
      if (pre) {
        navigator.clipboard?.writeText(extractCodeText(pre)).catch(() => {});
        copyBtn.innerHTML = CODE_CHECK_SVG;
        copyBtn.classList.add('copied');
        playSound('script');
        setTimeout(() => {
          copyBtn.innerHTML = CODE_COPY_SVG;
          copyBtn.classList.remove('copied');
        }, 1200);
      }
      return;
    }

    const clickCell = e.target.closest('td, th');
    if (clickCell && writeEditor.contains(clickCell)) {
      hideImgFloatBar();
      const tbl = clickCell.closest('table');
      if (!e.shiftKey && !tblDragSuppressClick) clearTableCellSelection(tbl);
      tblDragSuppressClick = false;
      showTableFloatBar(tbl, clickCell);
    } else {
      clearTableCellSelection();
      hideTableFloatBar();
    }

    if (e.target.classList.contains('osmium-img')) {
      selectWriteImage(e.target);
    } else {
      hideImgFloatBar();
    }
  });

  function selectWriteImage(img) {
    document.querySelectorAll('.osmium-img.selected-img').forEach(x => x.classList.remove('selected-img'));
    selectedWriteImg = img;
    img.classList.add('selected-img');
    const r = img.getBoundingClientRect();
    imgFloatBar.style.left = Math.max(16, r.left + r.width / 2 - 110) + 'px';
    imgFloatBar.style.top = Math.max(60, r.top - 42) + 'px';
    imgFloatBar.classList.add('open');
  }

  function hideImgFloatBar() {
    document.querySelectorAll('.osmium-img.selected-img').forEach(x => x.classList.remove('selected-img'));
    selectedWriteImg = null;
    imgFloatBar.classList.remove('open');
  }

  imgFloatBar.querySelectorAll('[data-imgw]').forEach(btn => {
    btn.addEventListener('click', () => {
      if (!selectedWriteImg) return;
      selectedWriteImg.style.width = btn.dataset.imgw;
      writeEditor.dispatchEvent(new Event('input'));
    });
  });

  document.getElementById('btnImgDelete').addEventListener('click', () => {
    if (!selectedWriteImg) return;
    selectedWriteImg.remove();
    hideImgFloatBar();
    writeEditor.dispatchEvent(new Event('input'));
  });

  // --- Premium Table Engine (Rounded Grid, Drag Resize, Multi-Select, Merge/Split & HUD) ---
  let tblPendingHit = null;
  let tblResizeState = null;
  let tblCellDragState = null;
  let tblDragSuppressClick = false;

  function buildTableGrid(table) {
    const rows = [...table.rows];
    const matrix = Array.from({ length: rows.length }, () => []);
    const cells = new Map();
    const order = [];
    let numCols = 0;

    rows.forEach((tr, r) => {
      let c = 0;
      [...tr.children].forEach((cell) => {
        if (cell.tagName !== 'TD' && cell.tagName !== 'TH') return;
        while (matrix[r][c]) c++;
        const rs = Math.max(1, Math.min(cell.rowSpan || 1, rows.length - r));
        const cs = Math.max(1, cell.colSpan || 1);
        const info = { cell, r, c, rs, cs };
        cells.set(cell, info);
        order.push(cell);
        for (let dr = 0; dr < rs; dr++) {
          for (let dc = 0; dc < cs; dc++) {
            matrix[r + dr][c + dc] = info;
          }
        }
        numCols = Math.max(numCols, c + cs);
        cell.classList.toggle('tbl-inner-left', cell === tr.firstElementChild && c > 0);
        c += cs;
      });
    });

    return { rows, matrix, cells, order, numRows: rows.length, numCols };
  }

  function hydrateTables() {
    writeEditor.querySelectorAll('table').forEach(tbl => buildTableGrid(tbl));
  }

  function getSelectedTableCells(table) {
    const scope = table || writeEditor;
    return [...scope.querySelectorAll('td.osmium-cell-selected, th.osmium-cell-selected')];
  }

  function clearTableCellSelection(exceptOrOnly = null) {
    const scope = exceptOrOnly && exceptOrOnly.tagName === 'TABLE' ? exceptOrOnly : writeEditor;
    scope.querySelectorAll('td.osmium-cell-selected, th.osmium-cell-selected').forEach(el => {
      el.classList.remove('osmium-cell-selected');
    });
  }

  function expandSelectionRect(grid, r1, c1, r2, c2) {
    let minR = Math.min(r1, r2), maxR = Math.max(r1, r2);
    let minC = Math.min(c1, c2), maxC = Math.max(c1, c2);
    let changed = true;
    while (changed) {
      changed = false;
      for (let r = minR; r <= maxR; r++) {
        for (let c = minC; c <= maxC; c++) {
          const info = grid.matrix[r]?.[c];
          if (!info) continue;
          if (info.r < minR) { minR = info.r; changed = true; }
          if (info.c < minC) { minC = info.c; changed = true; }
          if (info.r + info.rs - 1 > maxR) { maxR = info.r + info.rs - 1; changed = true; }
          if (info.c + info.cs - 1 > maxC) { maxC = info.c + info.cs - 1; changed = true; }
        }
      }
    }
    return { r1: minR, c1: minC, r2: maxR, c2: maxC };
  }

  function selectCellRect(table, cellA, cellB) {
    const grid = buildTableGrid(table);
    const a = grid.cells.get(cellA);
    const b = grid.cells.get(cellB);
    if (!a || !b) return;
    const rect = expandSelectionRect(
      grid,
      Math.min(a.r, b.r), Math.min(a.c, b.c),
      Math.max(a.r + a.rs - 1, b.r + b.rs - 1),
      Math.max(a.c + a.cs - 1, b.c + b.cs - 1)
    );
    clearTableCellSelection(writeEditor);
    for (let r = rect.r1; r <= rect.r2; r++) {
      for (let c = rect.c1; c <= rect.c2; c++) {
        const info = grid.matrix[r]?.[c];
        if (info) info.cell.classList.add('osmium-cell-selected');
      }
    }
    showTableFloatBar(table, cellA);
  }

  function ensureTableColgroup(table) {
    const grid = buildTableGrid(table);
    const n = Math.max(1, grid.numCols);
    let cg = table.querySelector(':scope > colgroup');
    const existingCols = cg ? [...cg.querySelectorAll('col')] : [];
    if (cg && existingCols.length === n && existingCols.every(col => col.style.width && col.style.width.endsWith('%'))) {
      table.style.tableLayout = 'fixed';
      return { cg, cols: existingCols, numCols: n };
    }
    const tblW = Math.max(table.getBoundingClientRect().width || 1, 1);
    const rawWidths = Array.from({ length: n }, () => 0);
    grid.cells.forEach((info) => {
      if (info.cs === 1 && !rawWidths[info.c]) {
        rawWidths[info.c] = info.cell.getBoundingClientRect().width;
      }
    });
    const knownSum = rawWidths.reduce((s, w) => s + w, 0);
    const missingCount = rawWidths.filter(w => !w).length;
    const fallbackW = missingCount ? Math.max(40, (tblW - knownSum) / missingCount) : 0;
    const finalWidths = rawWidths.map(w => w || fallbackW);
    const total = finalWidths.reduce((s, w) => s + w, 0) || 1;
    const pcts = finalWidths.map(w => (w / total) * 100);
    normalizeColPercentages(pcts);

    if (!cg) {
      cg = document.createElement('colgroup');
      table.prepend(cg);
    } else {
      cg.innerHTML = '';
    }
    const cols = pcts.map(pct => {
      const col = document.createElement('col');
      col.style.width = `${pct.toFixed(2)}%`;
      cg.appendChild(col);
      return col;
    });
    table.style.tableLayout = 'fixed';
    return { cg, cols, numCols: n };
  }

  function normalizeColPercentages(pcts) {
    const sum = pcts.reduce((a, b) => a + b, 0) || 100;
    for (let i = 0; i < pcts.length; i++) pcts[i] = (pcts[i] / sum) * 100;
    return pcts;
  }

  function distributeTableColumns(table) {
    if (!table) return;
    table.style.width = '100%';
    table.style.tableLayout = 'fixed';
    const grid = buildTableGrid(table);
    const n = Math.max(1, grid.numCols);
    let cg = table.querySelector(':scope > colgroup');
    if (!cg) { cg = document.createElement('colgroup'); table.prepend(cg); }
    cg.innerHTML = '';
    const each = (100 / n).toFixed(2);
    for (let i = 0; i < n; i++) {
      const col = document.createElement('col');
      col.style.width = `${each}%`;
      cg.appendChild(col);
    }
    onTableMutated(table);
    showToast('Colonnes équilibrées');
  }

  function isCellEmptyHtml(cell) {
    const clone = cell.cloneNode(true);
    clone.querySelectorAll('br').forEach(br => br.remove());
    return clone.textContent.trim().length === 0 && !clone.querySelector('img, svg, hr, table');
  }

  function cleanCellFragmentHtml(cell) {
    let html = cell.innerHTML.trim();
    html = html.replace(/^(<br\s*\/?>|\s)+/i, '').replace(/(<br\s*\/?>|\s)+$/i, '');
    return html;
  }

  function unwrapTheadToTbody(table) {
    const thead = table.querySelector(':scope > thead');
    if (!thead) return;
    let tbody = table.querySelector(':scope > tbody');
    if (!tbody) {
      tbody = document.createElement('tbody');
      table.appendChild(tbody);
    }
    const firstBody = tbody.firstChild;
    [...thead.children].forEach(tr => tbody.insertBefore(tr, firstBody));
    thead.remove();
  }

  function compactEmptyTableRows(table) {
    const rows = [...table.rows];
    for (let r = rows.length - 1; r >= 0; r--) {
      const tr = rows[r];
      const hasCell = [...tr.children].some(c => c.tagName === 'TD' || c.tagName === 'TH');
      if (hasCell) continue;
      const grid = buildTableGrid(table);
      grid.cells.forEach((info) => {
        if (info.r < r && info.r + info.rs > r) {
          info.cell.rowSpan = Math.max(1, (info.cell.rowSpan || 1) - 1);
          if (info.cell.rowSpan === 1) info.cell.removeAttribute('rowspan');
        }
      });
      tr.remove();
    }
  }

  function onTableMutated(table) {
    if (table && table.isConnected) buildTableGrid(table);
    updateTableFloatBarState();
    positionTableFloatBar();
    paginatePages();
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
  }

  function mergeTableRect(table, r1, c1, r2, c2) {
    let grid = buildTableGrid(table);
    const rect = expandSelectionRect(grid, r1, c1, r2, c2);
    const topLeftInfo = grid.matrix[rect.r1]?.[rect.c1];
    if (!topLeftInfo) return;

    const rStartSection = grid.rows[rect.r1]?.parentElement?.tagName;
    const rEndSection = grid.rows[rect.r2]?.parentElement?.tagName;
    if (rStartSection === 'THEAD' && rEndSection && rEndSection !== 'THEAD') {
      unwrapTheadToTbody(table);
      grid = buildTableGrid(table);
    }

    const anchor = grid.matrix[rect.r1][rect.c1].cell;
    const seen = new Set([anchor]);
    const chunks = [];
    if (!isCellEmptyHtml(anchor)) {
      const aHtml = cleanCellFragmentHtml(anchor);
      if (aHtml) chunks.push(aHtml);
    }
    for (let r = rect.r1; r <= rect.r2; r++) {
      for (let c = rect.c1; c <= rect.c2; c++) {
        const info = grid.matrix[r]?.[c];
        if (!info || seen.has(info.cell)) continue;
        seen.add(info.cell);
        if (!isCellEmptyHtml(info.cell)) {
          const part = cleanCellFragmentHtml(info.cell);
          if (part) chunks.push(part);
        }
        info.cell.remove();
      }
    }

    anchor.innerHTML = chunks.length ? chunks.join('<br>') : '<br>';
    const newCs = rect.c2 - rect.c1 + 1;
    const newRs = rect.r2 - rect.r1 + 1;
    if (newCs > 1) anchor.colSpan = newCs; else anchor.removeAttribute('colspan');
    if (newRs > 1) anchor.rowSpan = newRs; else anchor.removeAttribute('rowspan');
    compactEmptyTableRows(table);
    clearTableCellSelection(table);
    activeTable = table;
    activeTableCell = anchor;
    placeCaretAtEnd(anchor);
    onTableMutated(table);
  }

  function mergeSelectedCells(table) {
    if (!table) return;
    const selCells = getSelectedTableCells(table);
    if (selCells.length < 2) return;
    const grid = buildTableGrid(table);
    let r1 = Infinity, c1 = Infinity, r2 = -1, c2 = -1;
    selCells.forEach(cell => {
      const info = grid.cells.get(cell);
      if (!info) return;
      r1 = Math.min(r1, info.r);
      c1 = Math.min(c1, info.c);
      r2 = Math.max(r2, info.r + info.rs - 1);
      c2 = Math.max(c2, info.c + info.cs - 1);
    });
    if (r2 >= r1 && c2 >= c1) mergeTableRect(table, r1, c1, r2, c2);
  }

  function mergeAdjacentCell(cell, dir) {
    if (!cell) return;
    const table = cell.closest('table');
    if (!table) return;
    const grid = buildTableGrid(table);
    const info = grid.cells.get(cell);
    if (!info) return;
    const target = dir === 'right'
      ? grid.matrix[info.r]?.[info.c + info.cs]
      : grid.matrix[info.r + info.rs]?.[info.c];
    if (!target || target.cell === cell) {
      showToast(dir === 'right' ? 'Aucune cellule à droite' : 'Aucune cellule en dessous');
      return;
    }
    mergeTableRect(
      table,
      Math.min(info.r, target.r),
      Math.min(info.c, target.c),
      Math.max(info.r + info.rs - 1, target.r + target.rs - 1),
      Math.max(info.c + info.cs - 1, target.c + target.cs - 1)
    );
  }

  function splitTableCell(cell) {
    if (!cell) return;
    const table = cell.closest('table');
    if (!table) return;
    const rs = cell.rowSpan || 1;
    const cs = cell.colSpan || 1;
    if (rs <= 1 && cs <= 1) return;
    const grid = buildTableGrid(table);
    const info = grid.cells.get(cell);
    if (!info) return;

    const tag = cell.tagName.toLowerCase();
    cell.removeAttribute('colspan');
    cell.removeAttribute('rowspan');

    let afterNode = cell.nextSibling;
    for (let dc = 1; dc < cs; dc++) {
      const nc = document.createElement(tag);
      nc.innerHTML = '<br>';
      cell.parentElement.insertBefore(nc, afterNode);
    }

    for (let dr = 1; dr < rs; dr++) {
      const tr = grid.rows[info.r + dr];
      if (!tr) continue;
      let refNode = null;
      for (const existing of [...tr.children]) {
        const exInfo = grid.cells.get(existing);
        if (exInfo && exInfo.c >= info.c + cs) { refNode = existing; break; }
      }
      for (let dc = 0; dc < cs; dc++) {
        const nc = document.createElement(tr.parentElement?.tagName === 'THEAD' ? 'th' : 'td');
        nc.innerHTML = '<br>';
        tr.insertBefore(nc, refNode);
      }
    }

    activeTable = table;
    activeTableCell = cell;
    clearTableCellSelection(table);
    placeCaretAtStart(cell);
    onTableMutated(table);
  }

  function insertTableRow(cell, side = 'below') {
    if (!cell) return;
    const table = cell.closest('table');
    if (!table) return;
    const grid = buildTableGrid(table);
    const info = grid.cells.get(cell);
    if (!info) return;

    const insRowIdx = side === 'above' ? info.r : info.r + info.rs;
    const refTr = grid.rows[info.r];
    const inThead = refTr.parentElement?.tagName === 'THEAD';
    let targetSection = refTr.parentElement;
    let insertBeforeTr = null;

    if (inThead && side === 'below' && insRowIdx === (refTr.parentElement.rows?.length || 1)) {
      let tbody = table.querySelector(':scope > tbody');
      if (!tbody) { tbody = document.createElement('tbody'); table.appendChild(tbody); }
      targetSection = tbody;
      insertBeforeTr = tbody.firstElementChild;
    } else if (side === 'above') {
      insertBeforeTr = refTr;
    } else {
      const afterBoundaryTr = grid.rows[insRowIdx];
      if (afterBoundaryTr && afterBoundaryTr.parentElement === targetSection) insertBeforeTr = afterBoundaryTr;
      else insertBeforeTr = null;
    }

    const useTh = targetSection?.tagName === 'THEAD';
    const newTr = document.createElement('tr');
    const handledCross = new Set();
    let firstNewCell = null;

    for (let c = 0; c < grid.numCols;) {
      const up = grid.matrix[insRowIdx - 1]?.[c];
      const down = grid.matrix[insRowIdx]?.[c];
      if (up && down && up.cell === down.cell && !handledCross.has(up.cell)) {
        up.cell.rowSpan = (up.cell.rowSpan || 1) + 1;
        handledCross.add(up.cell);
        c += up.cs;
      } else {
        const nc = document.createElement(useTh ? 'th' : 'td');
        nc.innerHTML = '<br>';
        newTr.appendChild(nc);
        if (!firstNewCell) firstNewCell = nc;
        c += 1;
      }
    }

    targetSection.insertBefore(newTr, insertBeforeTr);
    clearTableCellSelection(table);
    activeTable = table;
    activeTableCell = firstNewCell || cell;
    if (firstNewCell) placeCaretAtStart(firstNewCell);
    onTableMutated(table);
  }

  function insertTableCol(cell, side = 'right') {
    if (!cell) return;
    const table = cell.closest('table');
    if (!table) return;
    const grid = buildTableGrid(table);
    const info = grid.cells.get(cell);
    if (!info) return;

    const insCol = side === 'left' ? info.c : info.c + info.cs;
    const { cg, cols } = ensureTableColgroup(table);
    const curPcts = cols.map(c => parseFloat(c.style.width) || (100 / Math.max(1, cols.length)));
    const newColPct = Math.max(10, 100 / (cols.length + 1));
    const scale = (100 - newColPct) / (curPcts.reduce((a, b) => a + b, 0) || 100);
    const updatedPcts = curPcts.map(p => p * scale);
    updatedPcts.splice(Math.min(insCol, updatedPcts.length), 0, newColPct);
    normalizeColPercentages(updatedPcts);
    cg.innerHTML = '';
    updatedPcts.forEach(p => {
      const col = document.createElement('col');
      col.style.width = `${p.toFixed(2)}%`;
      cg.appendChild(col);
    });

    const crossed = new Set();
    let focusCell = null;
    grid.rows.forEach((tr, r) => {
      const spanLeft = grid.matrix[r]?.[insCol - 1];
      const spanRight = grid.matrix[r]?.[insCol];
      if (spanLeft && spanRight && spanLeft.cell === spanRight.cell) {
        if (!crossed.has(spanLeft.cell)) {
          spanLeft.cell.colSpan = (spanLeft.cell.colSpan || 1) + 1;
          crossed.add(spanLeft.cell);
        }
        return;
      }
      let refNode = null;
      for (const existing of [...tr.children]) {
        const exInfo = grid.cells.get(existing);
        if (exInfo && exInfo.c >= insCol) { refNode = existing; break; }
      }
      const nc = document.createElement(tr.parentElement?.tagName === 'THEAD' ? 'th' : 'td');
      nc.innerHTML = '<br>';
      tr.insertBefore(nc, refNode);
      if (r === info.r && !focusCell) focusCell = nc;
    });

    clearTableCellSelection(table);
    activeTable = table;
    activeTableCell = focusCell || cell;
    if (focusCell) placeCaretAtStart(focusCell);
    onTableMutated(table);
  }

  function deleteTableRow(cell) {
    if (!cell) return;
    const table = cell.closest('table');
    if (!table) return;
    const grid = buildTableGrid(table);
    const info = grid.cells.get(cell);
    if (!info) return;
    if (grid.numRows <= 1) { deleteWholeTable(table); return; }

    const r = info.r;
    const tr = grid.rows[r];
    const nextTr = grid.rows[r + 1];
    const seen = new Set();

    for (let c = 0; c < grid.numCols; c++) {
      const cellInfo = grid.matrix[r]?.[c];
      if (!cellInfo || seen.has(cellInfo.cell)) continue;
      seen.add(cellInfo.cell);
      if (cellInfo.r === r && cellInfo.rs > 1 && nextTr) {
        const moved = cellInfo.cell;
        moved.rowSpan = cellInfo.rs - 1;
        if (moved.rowSpan <= 1) moved.removeAttribute('rowspan');
        let refNode = null;
        for (const existing of [...nextTr.children]) {
          const exInfo = grid.cells.get(existing);
          if (exInfo && exInfo.c > c) { refNode = existing; break; }
        }
        nextTr.insertBefore(moved, refNode);
      } else if (cellInfo.r < r) {
        cellInfo.cell.rowSpan = Math.max(1, (cellInfo.cell.rowSpan || 1) - 1);
        if (cellInfo.cell.rowSpan <= 1) cellInfo.cell.removeAttribute('rowspan');
      }
    }

    const section = tr.parentElement;
    tr.remove();
    if (section && (section.tagName === 'THEAD' || section.tagName === 'TBODY') && section.children.length === 0) {
      section.remove();
    }
    const nextFocus = table.querySelector('td, th');
    clearTableCellSelection(table);
    if (nextFocus) {
      activeTableCell = nextFocus;
      placeCaretAtStart(nextFocus);
      onTableMutated(table);
    } else {
      deleteWholeTable(table);
    }
  }

  function deleteTableCol(cell) {
    if (!cell) return;
    const table = cell.closest('table');
    if (!table) return;
    const grid = buildTableGrid(table);
    const info = grid.cells.get(cell);
    if (!info) return;
    if (grid.numCols <= 1) { deleteWholeTable(table); return; }

    const colIdx = info.c;
    const seen = new Set();
    for (let r = 0; r < grid.numRows; r++) {
      const ci = grid.matrix[r]?.[colIdx];
      if (!ci || seen.has(ci.cell)) continue;
      seen.add(ci.cell);
      if (ci.cs > 1) {
        ci.cell.colSpan = ci.cs - 1;
        if (ci.cell.colSpan <= 1) ci.cell.removeAttribute('colspan');
      } else {
        ci.cell.remove();
      }
    }
    const cg = table.querySelector(':scope > colgroup');
    if (cg) {
      const colEl = cg.children[colIdx];
      if (colEl) colEl.remove();
      const pcts = [...cg.children].map(c => parseFloat(c.style.width) || 10);
      if (pcts.length) {
        normalizeColPercentages(pcts);
        [...cg.children].forEach((c, i) => { c.style.width = `${pcts[i].toFixed(2)}%`; });
      }
    }
    compactEmptyTableRows(table);
    const nextFocus = table.querySelector('td, th');
    clearTableCellSelection(table);
    if (nextFocus) {
      activeTableCell = nextFocus;
      placeCaretAtStart(nextFocus);
      onTableMutated(table);
    } else {
      deleteWholeTable(table);
    }
  }

  function deleteWholeTable(table) {
    if (!table) return;
    const p = ensureTrailingParagraphAfter(table);
    table.remove();
    hideTableFloatBar();
    placeCaretAtStart(p);
    paginatePages();
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
    playSound('tap');
  }

  function toggleTableHeader(table) {
    if (!table) return;
    const grid = buildTableGrid(table);
    const firstRow = grid.rows[0];
    if (!firstRow) return;
    const isCurrentlyThead = firstRow.parentElement?.tagName === 'THEAD';
    if (isCurrentlyThead) {
      unwrapTheadToTbody(table);
      [...firstRow.children].forEach(th => {
        if (th.tagName === 'TH') {
          const td = document.createElement('td');
          [...th.attributes].forEach(a => td.setAttribute(a.name, a.value));
          td.innerHTML = th.innerHTML;
          th.replaceWith(td);
        }
      });
    } else {
      let hasCrossSpan = false;
      for (let c = 0; c < grid.numCols; c++) {
        if (grid.matrix[0]?.[c]?.rs > 1) { hasCrossSpan = true; break; }
      }
      if (hasCrossSpan) {
        showToast('Fractionnez d’abord les cellules fusionnées sur plusieurs lignes');
        return;
      }
      let thead = table.querySelector(':scope > thead');
      if (!thead) {
        thead = document.createElement('thead');
        const cg = table.querySelector(':scope > colgroup');
        if (cg) cg.after(thead);
        else table.prepend(thead);
      }
      [...firstRow.children].forEach(td => {
        if (td.tagName === 'TD') {
          const th = document.createElement('th');
          [...td.attributes].forEach(a => th.setAttribute(a.name, a.value));
          th.innerHTML = td.innerHTML;
          td.replaceWith(th);
        }
      });
      thead.appendChild(firstRow);
    }
    const nextFocus = table.querySelector('th, td');
    if (nextFocus) { activeTableCell = nextFocus; placeCaretAtStart(nextFocus); }
    onTableMutated(table);
  }

  function applyTableCellStyle(table, { bg, align }) {
    if (!table) return;
    const selected = getSelectedTableCells(table);
    const targets = selected.length ? selected : (activeTableCell && table.contains(activeTableCell) ? [activeTableCell] : []);
    if (!targets.length) return;
    targets.forEach(cell => {
      if (bg !== undefined) cell.style.backgroundColor = bg || '';
      if (align) cell.style.textAlign = align;
    });
    onTableMutated(table);
  }

  function insertPremiumTable(rows = 2, cols = 2) {
    focusWriteEditor();
    const colPct = (100 / cols).toFixed(2);
    const colGroupHtml = `<colgroup>${Array.from({ length: cols }, () => `<col style="width:${colPct}%">`).join('')}</colgroup>`;
    const ths = Array.from({ length: cols }, (_, i) => `<th>Colonne ${i + 1}</th>`).join('');
    const bodyRows = Array.from({ length: Math.max(1, rows - 1) }, () =>
      `<tr>${Array.from({ length: cols }, () => '<td>Texte</td>').join('')}</tr>`
    ).join('');
    const tableIdMarker = `data-new-tbl="${Date.now()}"`;
    document.execCommand('insertHTML', false, `<table ${tableIdMarker} style="table-layout:fixed">${colGroupHtml}<thead><tr>${ths}</tr></thead><tbody>${bodyRows}</tbody></table><p><br></p>`);
    const inserted = writeEditor.querySelector(`table[${tableIdMarker}]`);
    if (inserted) {
      inserted.removeAttribute('data-new-tbl');
      hydrateTables();
      const firstCell = inserted.querySelector('th, td');
      if (firstCell) {
        const range = document.createRange();
        range.selectNodeContents(firstCell);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        showTableFloatBar(inserted, firstCell);
      }
    }
    paginatePages();
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
  }

  function navigateTableCell(cell, dir) {
    const table = cell.closest('table');
    if (!table) return;
    const grid = buildTableGrid(table);
    const idx = grid.order.indexOf(cell);
    if (idx < 0) return;
    const nextIdx = idx + dir;
    if (nextIdx >= grid.order.length) {
      insertTableRow(grid.order[grid.order.length - 1], 'below');
      return;
    }
    if (nextIdx < 0) return;
    const dest = grid.order[nextIdx];
    activeTable = table;
    activeTableCell = dest;
    clearTableCellSelection(table);
    const r = document.createRange();
    r.selectNodeContents(dest);
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    showTableFloatBar(table, dest);
  }

  function ensureTrailingParagraphAfter(el) {
    const nxt = el.nextElementSibling;
    if (nxt && /^(P|DIV|H1|H2|H3)$/i.test(nxt.tagName)) return nxt;
    const p = document.createElement('p');
    p.innerHTML = '<br>';
    el.after(p);
    return p;
  }

  function isCaretAtLastVisualLine(cell, sel) {
    if (!sel || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0).cloneRange();
    range.collapse(false);
    const afterRange = document.createRange();
    afterRange.selectNodeContents(cell);
    afterRange.setStart(range.endContainer, range.endOffset);
    const tailText = afterRange.toString().trim();
    if (!tailText) return true;
    const caretRect = range.getBoundingClientRect();
    const cellRect = cell.getBoundingClientRect();
    return caretRect.height > 0 && (cellRect.bottom - caretRect.bottom) < Math.max(18, caretRect.height * 1.15);
  }

  function showTableFloatBar(table, cell) {
    if (!tableFloatBar || !table || !table.isConnected) return;
    activeTable = table;
    if (cell && table.contains(cell)) activeTableCell = cell;
    updateTableFloatBarState();
    tableFloatBar.classList.add('open');
    positionTableFloatBar();
  }

  function hideTableFloatBar() {
    if (tableFloatBar) tableFloatBar.classList.remove('open');
    activeTable = null;
    activeTableCell = null;
    clearTableCellSelection();
  }

  function positionTableFloatBar() {
    if (!tableFloatBar || !activeTable || !activeTable.isConnected || !tableFloatBar.classList.contains('open')) return;
    const tr = activeTable.getBoundingClientRect();
    if (tr.width === 0 || tr.height === 0 || tr.bottom < 50 || tr.top > window.innerHeight - 20) {
      tableFloatBar.style.opacity = '0';
      tableFloatBar.style.pointerEvents = 'none';
      return;
    }
    tableFloatBar.style.opacity = '';
    tableFloatBar.style.pointerEvents = '';
    const barRect = tableFloatBar.getBoundingClientRect();
    const barW = barRect.width || 480;
    const barH = barRect.height || 34;
    const left = Math.min(Math.max(12, tr.left + tr.width / 2 - barW / 2), window.innerWidth - barW - 12);
    let top = tr.top - barH - 8;
    if (top < 58) {
      const cellR = activeTableCell?.getBoundingClientRect?.();
      if (cellR && cellR.top - barH - 8 >= 58) top = cellR.top - barH - 8;
      else top = Math.min(tr.bottom + 8, window.innerHeight - barH - 36);
    }
    tableFloatBar.style.left = `${Math.round(left)}px`;
    tableFloatBar.style.top = `${Math.round(Math.max(58, top))}px`;
  }

  function updateTableFloatBarState() {
    if (!tableFloatBar || !activeTable) return;
    const selCount = getSelectedTableCells(activeTable).length;
    const canSplit = !!(activeTableCell && ((activeTableCell.colSpan || 1) > 1 || (activeTableCell.rowSpan || 1) > 1));
    const grid = buildTableGrid(activeTable);
    const info = activeTableCell ? grid.cells.get(activeTableCell) : null;
    const hasRight = !!(info && grid.matrix[info.r]?.[info.c + info.cs]);
    const hasDown = !!(info && grid.matrix[info.r + info.rs]?.[info.c]);

    const btnMergeSel = document.getElementById('btnTblMergeSel');
    const btnSplit = document.getElementById('btnTblSplit');
    const btnMergeRight = document.getElementById('btnTblMergeRight');
    const btnMergeDown = document.getElementById('btnTblMergeDown');
    const btnHeader = document.getElementById('btnTblHeader');

    if (btnMergeSel) {
      btnMergeSel.disabled = selCount < 2;
      btnMergeSel.classList.toggle('accent', selCount >= 2);
      btnMergeSel.textContent = selCount >= 2 ? `Fusionner (${selCount})` : 'Fusionner';
    }
    if (btnSplit) btnSplit.disabled = !canSplit;
    if (btnMergeRight) btnMergeRight.disabled = !hasRight;
    if (btnMergeDown) btnMergeDown.disabled = !hasDown;
    if (btnHeader) btnHeader.classList.toggle('accent', !!activeTable.tHead);
  }

  if (tableFloatBar) {
    tableFloatBar.addEventListener('mousedown', (e) => e.preventDefault());
    document.getElementById('btnTblAddRow')?.addEventListener('click', () => activeTableCell && insertTableRow(activeTableCell, 'below'));
    document.getElementById('btnTblAddCol')?.addEventListener('click', () => activeTableCell && insertTableCol(activeTableCell, 'right'));
    document.getElementById('btnTblDelRow')?.addEventListener('click', () => activeTableCell && deleteTableRow(activeTableCell));
    document.getElementById('btnTblDelCol')?.addEventListener('click', () => activeTableCell && deleteTableCol(activeTableCell));
    document.getElementById('btnTblMergeRight')?.addEventListener('click', () => activeTableCell && mergeAdjacentCell(activeTableCell, 'right'));
    document.getElementById('btnTblMergeDown')?.addEventListener('click', () => activeTableCell && mergeAdjacentCell(activeTableCell, 'down'));
    document.getElementById('btnTblMergeSel')?.addEventListener('click', () => activeTable && mergeSelectedCells(activeTable));
    document.getElementById('btnTblSplit')?.addEventListener('click', () => activeTableCell && splitTableCell(activeTableCell));
    document.getElementById('btnTblEqualCols')?.addEventListener('click', () => activeTable && distributeTableColumns(activeTable));
    document.getElementById('btnTblHeader')?.addEventListener('click', () => activeTable && toggleTableHeader(activeTable));
    document.getElementById('btnTblDelete')?.addEventListener('click', () => activeTable && deleteWholeTable(activeTable));
    tableFloatBar.querySelectorAll('[data-tbl-align]').forEach(btn => {
      btn.addEventListener('click', () => applyTableCellStyle(activeTable, { align: btn.dataset.tblAlign }));
    });
    tableFloatBar.querySelectorAll('[data-tbl-bg]').forEach(btn => {
      btn.addEventListener('click', () => applyTableCellStyle(activeTable, { bg: btn.dataset.tblBg }));
    });
  }

  function detectTableBorderHit(e) {
    const cell = e.target.closest?.('.osmium-page-inner td, .osmium-page-inner th');
    if (!cell || !writeEditor.contains(cell)) return null;
    const table = cell.closest('table');
    if (!table) return null;
    const rect = cell.getBoundingClientRect();
    const EDGE = 5;
    if (rect.right - e.clientX <= EDGE && rect.right - e.clientX >= -3 && e.clientY >= rect.top - 2 && e.clientY <= rect.bottom + 2) {
      const grid = buildTableGrid(table);
      const info = grid.cells.get(cell);
      if (info) return { kind: 'col', table, cell, grid, colIdx: info.c + info.cs - 1, edgeX: rect.right };
    }
    if (rect.bottom - e.clientY <= EDGE && rect.bottom - e.clientY >= -3 && e.clientX >= rect.left - 2 && e.clientX <= rect.right + 2) {
      const tr = cell.closest('tr');
      if (tr) return { kind: 'row', table, cell, tr, edgeY: rect.bottom };
    }
    return null;
  }

  writeEditor.addEventListener('mousemove', (e) => {
    if (tblResizeState || tblCellDragState?.active) return;
    if (typeof selectedBlocks !== 'undefined' && selectedBlocks.length) return;
    const hit = detectTableBorderHit(e);
    tblPendingHit = hit;
    writeEditor.classList.toggle('tbl-cursor-col', hit?.kind === 'col');
    writeEditor.classList.toggle('tbl-cursor-row', hit?.kind === 'row');
  });

  writeEditor.addEventListener('mouseleave', () => {
    if (!tblResizeState) {
      tblPendingHit = null;
      writeEditor.classList.remove('tbl-cursor-col', 'tbl-cursor-row');
    }
  });

  writeEditor.addEventListener('dblclick', (e) => {
    const hit = detectTableBorderHit(e);
    if (!hit) return;
    e.preventDefault();
    if (hit.kind === 'col') distributeTableColumns(hit.table);
    else if (hit.kind === 'row' && hit.tr) {
      hit.tr.style.height = '';
      onTableMutated(hit.table);
      showToast('Hauteur de ligne auto');
    }
  });

  writeEditor.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    const hit = detectTableBorderHit(e);
    if (hit) {
      e.preventDefault();
      e.stopPropagation();
      const tr = hit.table.getBoundingClientRect();
      if (hit.kind === 'col') {
        const { cols, numCols } = ensureTableColgroup(hit.table);
        const startPcts = cols.map(c => parseFloat(c.style.width) || (100 / numCols));
        const pageInner = hit.table.closest('.osmium-page-inner');
        const pcs = pageInner ? getComputedStyle(pageInner) : null;
        const maxWidthPx = pageInner
          ? Math.max(200, pageInner.clientWidth - parseFloat(pcs.paddingLeft || 0) - parseFloat(pcs.paddingRight || 0))
          : 640;
        tblResizeState = {
          kind: 'col', table: hit.table, cols, colIdx: hit.colIdx, numCols,
          startX: e.clientX, startTableW: tr.width, maxWidthPx, startPcts
        };
        if (tblResizeGuide) {
          tblResizeGuide.style.left = `${hit.edgeX}px`;
          tblResizeGuide.style.top = `${tr.top}px`;
          tblResizeGuide.style.width = '2px';
          tblResizeGuide.style.height = `${tr.height}px`;
          tblResizeGuide.style.display = 'block';
        }
      } else {
        const startH = hit.tr.getBoundingClientRect().height;
        tblResizeState = {
          kind: 'row', table: hit.table, tr: hit.tr,
          startY: e.clientY, startH
        };
        if (tblResizeGuide) {
          tblResizeGuide.style.left = `${tr.left}px`;
          tblResizeGuide.style.top = `${hit.edgeY}px`;
          tblResizeGuide.style.width = `${tr.width}px`;
          tblResizeGuide.style.height = '2px';
          tblResizeGuide.style.display = 'block';
        }
      }
      return;
    }

    const cell = e.target.closest?.('.osmium-page-inner td, .osmium-page-inner th');
    if (cell && writeEditor.contains(cell)) {
      if (e.shiftKey && activeTableCell && activeTableCell !== cell && activeTableCell.closest('table') === cell.closest('table')) {
        e.preventDefault();
        selectCellRect(cell.closest('table'), activeTableCell, cell);
        return;
      }
      tblCellDragState = { active: true, dragged: false, anchorCell: cell, table: cell.closest('table') };
    }
  });

  document.addEventListener('mousemove', (e) => {
    if (tblResizeState) {
      if (tblResizeState.kind === 'col') {
        const dx = e.clientX - tblResizeState.startX;
        if (tblResizeState.colIdx < tblResizeState.numCols - 1) {
          const i = tblResizeState.colIdx;
          const totalPair = tblResizeState.startPcts[i] + tblResizeState.startPcts[i + 1];
          const dPct = (dx / Math.max(tblResizeState.startTableW, 1)) * 100;
          const minPct = Math.min(8, totalPair / 3);
          const nextLeft = Math.min(totalPair - minPct, Math.max(minPct, tblResizeState.startPcts[i] + dPct));
          const nextRight = totalPair - nextLeft;
          tblResizeState.cols[i].style.width = `${nextLeft.toFixed(2)}%`;
          tblResizeState.cols[i + 1].style.width = `${nextRight.toFixed(2)}%`;
        } else {
          const newPx = Math.min(tblResizeState.maxWidthPx, Math.max(160, tblResizeState.startTableW + dx));
          tblResizeState.table.style.width = `${((newPx / tblResizeState.maxWidthPx) * 100).toFixed(2)}%`;
        }
        if (tblResizeGuide) tblResizeGuide.style.left = `${e.clientX}px`;
      } else if (tblResizeState.kind === 'row') {
        const dy = e.clientY - tblResizeState.startY;
        const nextH = Math.max(26, Math.round(tblResizeState.startH + dy));
        tblResizeState.tr.style.height = `${nextH}px`;
        if (tblResizeGuide) tblResizeGuide.style.top = `${tblResizeState.tr.getBoundingClientRect().bottom}px`;
      }
      positionTableFloatBar();
      return;
    }

    if (tblCellDragState?.active) {
      const hoverCell = document.elementFromPoint(e.clientX, e.clientY)?.closest?.('td, th');
      if (hoverCell && hoverCell.closest('table') === tblCellDragState.table && hoverCell !== tblCellDragState.anchorCell) {
        if (!tblCellDragState.dragged) {
          tblCellDragState.dragged = true;
          window.getSelection()?.removeAllRanges();
        }
        selectCellRect(tblCellDragState.table, tblCellDragState.anchorCell, hoverCell);
      }
    }
  });

  document.addEventListener('mouseup', () => {
    if (tblResizeState) {
      const mutatedTable = tblResizeState.table;
      tblResizeState = null;
      tblPendingHit = null;
      writeEditor.classList.remove('tbl-cursor-col', 'tbl-cursor-row');
      if (tblResizeGuide) tblResizeGuide.style.display = 'none';
      onTableMutated(mutatedTable);
    }
    if (tblCellDragState) {
      if (tblCellDragState.dragged) {
        tblDragSuppressClick = true;
        updateTableFloatBarState();
      }
      tblCellDragState = null;
    }
  });

  document.addEventListener('click', (e) => {
    if (activeTable && !e.target.closest('#writeEditor') && !e.target.closest('#tableFloatBar') && !e.target.closest('#iosContextMenu')) {
      hideTableFloatBar();
    }
  });

  // --- Drag & Drop Images across Write, Sheet & Slide ---
  function wireDropZone(viewEl, overlayEl, onDropFiles) {
    let depth = 0;
    viewEl.addEventListener('dragenter', (e) => {
      if (e.dataTransfer?.types?.includes('Files')) {
        e.preventDefault();
        depth++;
        overlayEl.classList.add('active');
      }
    });
    viewEl.addEventListener('dragover', (e) => {
      if (e.dataTransfer?.types?.includes('Files')) e.preventDefault();
    });
    viewEl.addEventListener('dragleave', () => {
      depth = Math.max(0, depth - 1);
      if (depth === 0) overlayEl.classList.remove('active');
    });
    viewEl.addEventListener('drop', (e) => {
      depth = 0;
      overlayEl.classList.remove('active');
      const files = [...(e.dataTransfer?.files || [])].filter(f => f.type.startsWith('image/'));
      if (files.length) {
        e.preventDefault();
        onDropFiles(files, e);
      }
    });
  }

  wireDropZone(document.getElementById('view-write'), document.getElementById('writeDropOverlay'), (files) => {
    files.forEach(f => insertImageIntoTarget(f, 'write'));
  });
  wireDropZone(document.getElementById('view-sheet'), document.getElementById('sheetDropOverlay'), (files, e) => {
    const td = e.target.closest('td[data-ref]');
    insertImageIntoTarget(files[0], 'sheet', td ? td.dataset.ref : selectedCell);
  });
  wireDropZone(document.getElementById('view-slide'), document.getElementById('slideDropOverlay'), (files) => {
    insertImageIntoTarget(files[0], 'slide');
  });
  wireDropZone(document.getElementById('view-draw'), document.getElementById('drawDropOverlay'), (files) => {
    insertImageIntoTarget(files[0], 'draw');
  });

  // --- Modern Blocks & Slash (/) Menu ---
  function insertChecklistRow() {
    focusWriteEditor();
    document.execCommand('insertHTML', false, '<div class="osmium-check-row"><span class="osmium-check-box" contenteditable="false"></span><span class="osmium-check-text">Tâche à faire</span></div><p><br></p>');
    writeEditor.dispatchEvent(new Event('input'));
  }

  function insertCalloutBlock() {
    focusWriteEditor();
    document.execCommand('insertHTML', false, '<div class="osmium-callout"><strong>Note :</strong> Point important à retenir.</div><p><br></p>');
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
  }

  function insertToggleBlock() {
    focusWriteEditor();
    document.execCommand('insertHTML', false, '<details class="osmium-toggle" open><summary>Titre déployable</summary><div class="osmium-toggle-body">Contenu détaillé à afficher ou masquer...</div></details><p><br></p>');
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
  }

  // --- Hover Definition Chip & Tooltip ---
  const defHoverTooltip = document.getElementById('defHoverTooltip');
  const defTooltipWord = document.getElementById('defTooltipWord');
  const defTooltipBody = document.getElementById('defTooltipBody');
  const defModal = document.getElementById('defModal');
  const defWordInput = document.getElementById('defWordInput');
  const defTextInput = document.getElementById('defTextInput');
  let editingDefChip = null;
  let savedDefRange = null;
  let lastWriteRange = null;
  let draggedInlineChip = null;
  let draggedCodeWrap = null;

  const multiMoveBar = document.getElementById('multiMoveBar');
  const multiMoveDrag = document.getElementById('multiMoveDrag');
  const multiMoveCount = document.getElementById('multiMoveCount');
  const btnMultiUp = document.getElementById('btnMultiUp');
  const btnMultiDown = document.getElementById('btnMultiDown');
  const btnMultiClear = document.getElementById('btnMultiClear');
  let selectedBlocks = [];
  let previewWiggleItems = [];
  let lastMultiAnchor = null;
  let draggedBlockGroup = [];
  let skipNextMultiClearClick = false;

  function clearBlockDropIndicators() {
    writeEditor.querySelectorAll('.osmium-block-drop-before, .osmium-block-drop-after').forEach(el => {
      el.classList.remove('osmium-block-drop-before', 'osmium-block-drop-after');
    });
  }

  function isInlineChipEl(el) {
    return !!(el && el.nodeType === 1 && el.matches('.osmium-def-chip, .osmium-tag, .osmium-attn-badge'));
  }

  function getTopBlockInPage(node) {
    const el = node?.nodeType === 1 ? node : node?.parentElement;
    if (!el || !writeEditor.contains(el)) return null;
    const pageInner = el.closest('.osmium-page-inner');
    if (!pageInner) return null;
    let cur = el;
    while (cur && cur.parentElement !== pageInner) cur = cur.parentElement;
    return cur && cur.parentElement === pageInner ? cur : null;
  }

  function getAllTopBlocks() {
    return [...writeEditor.querySelectorAll('.osmium-page-inner > *')];
  }

  function isNodeAtStartOfBlock(node, blk) {
    if (!node || !blk) return false;
    if (node === blk) return true;
    let cur = node;
    while (cur && cur !== blk) {
      let prev = cur.previousSibling;
      while (prev && prev.nodeType === Node.TEXT_NODE && !prev.nodeValue) prev = prev.previousSibling;
      if (prev) return false;
      cur = cur.parentElement;
    }
    return cur === blk;
  }

  function normalizeItemOrder(items) {
    const unique = [...new Set(items.filter(el => el && el.isConnected && writeEditor.contains(el)))];
    unique.sort((a, b) => (a === b ? 0 : (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1)));
    return unique.filter((el, idx) => !unique.some((other, j) => j !== idx && other.contains(el)));
  }

  function getOrderedSelectedBlocks() {
    selectedBlocks = normalizeItemOrder(selectedBlocks);
    return selectedBlocks;
  }

  function getBlocksFromSelection() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || sel.isCollapsed) return [];
    const r = sel.getRangeAt(0);
    if (!writeEditor.contains(r.startContainer) || !writeEditor.contains(r.endContainer)) return [];
    const startPre = r.startContainer.parentElement?.closest?.('.osmium-code-pre');
    if (startPre && startPre === r.endContainer.parentElement?.closest?.('.osmium-code-pre')) return [];
    const startBlk = getTopBlockInPage(r.startContainer);
    const endBlk = getTopBlockInPage(r.endContainer);
    if (!startBlk || !endBlk) return [];
    const all = getAllTopBlocks();
    const sIdx = all.indexOf(startBlk);
    let eIdx = all.indexOf(endBlk);
    if (sIdx < 0 || eIdx < 0) return [];
    const lo = Math.min(sIdx, eIdx);
    let hi = Math.max(sIdx, eIdx);
    if (hi > lo && r.endOffset === 0 && endBlk === all[hi] && isNodeAtStartOfBlock(r.endContainer, endBlk)) {
      hi -= 1;
    }
    return hi - lo + 1 >= 2 ? all.slice(lo, hi + 1) : [];
  }

  function clearPreviewWiggle() {
    previewWiggleItems.forEach(el => {
      if (el && !selectedBlocks.includes(el)) el.classList.remove('ios-wiggle');
    });
    previewWiggleItems = [];
  }

  function applyMultiSelectionVisuals() {
    const ordered = getOrderedSelectedBlocks();
    writeEditor.querySelectorAll('.osmium-multi-selected, .ios-wiggle').forEach(el => {
      if (!ordered.includes(el) && !previewWiggleItems.includes(el) && el !== draggedCodeWrap && el !== draggedInlineChip) {
        el.classList.remove('osmium-multi-selected', 'ios-wiggle');
        if (!isInlineChipEl(el)) el.removeAttribute('draggable');
      }
    });
    ordered.forEach(el => {
      el.classList.add('osmium-multi-selected', 'ios-wiggle');
      el.draggable = true;
    });
  }

  function setMultiBlocks(items) {
    clearPreviewWiggle();
    selectedBlocks = normalizeItemOrder(items);
    applyMultiSelectionVisuals();
    syncMultiMoveBar();
  }

  function clearMultiSelection() {
    clearPreviewWiggle();
    selectedBlocks.forEach(el => {
      el.classList.remove('osmium-multi-selected', 'ios-wiggle', 'dragging');
      if (!isInlineChipEl(el)) el.removeAttribute('draggable');
    });
    selectedBlocks = [];
    lastMultiAnchor = null;
    if (multiMoveBar) {
      multiMoveBar.style.opacity = '';
      multiMoveBar.style.pointerEvents = '';
    }
    syncMultiMoveBar();
  }

  function syncMultiMoveBar() {
    if (!multiMoveBar) return;
    if (!document.getElementById('view-write')?.classList.contains('active')) {
      multiMoveBar.classList.remove('open');
      return;
    }
    const selItems = getOrderedSelectedBlocks();
    const activeItems = selItems.length ? selItems : getBlocksFromSelection();
    if (!activeItems.length) {
      multiMoveBar.classList.remove('open');
      return;
    }
    const isChips = activeItems.every(isInlineChipEl);
    if (multiMoveCount) {
      const n = activeItems.length;
      multiMoveCount.textContent = isChips
        ? `${n} puce${n > 1 ? 's' : ''}`
        : `${n} bloc${n > 1 ? 's' : ''}`;
    }
    let minL = Infinity, maxR = -Infinity, minT = Infinity, maxB = -Infinity;
    activeItems.forEach(el => {
      const r = el.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) return;
      minL = Math.min(minL, r.left);
      maxR = Math.max(maxR, r.right);
      minT = Math.min(minT, r.top);
      maxB = Math.max(maxB, r.bottom);
    });
    if (!isFinite(minT)) {
      multiMoveBar.classList.remove('open');
      return;
    }
    const barW = 248;
    const center = (minL + maxR) / 2;
    const left = Math.max(16, Math.min(window.innerWidth - barW - 16, center - barW / 2));
    const top = minT >= 98 ? minT - 44 : Math.min(window.innerHeight - 54, maxB + 8);
    multiMoveBar.style.left = `${Math.round(left)}px`;
    multiMoveBar.style.top = `${Math.round(top)}px`;
    multiMoveBar.classList.add('open');
  }

  function getMovableBlockList(items) {
    const raw = [];
    items.forEach(el => {
      const top = el.parentElement?.classList?.contains('osmium-page-inner') ? el : getTopBlockInPage(el);
      if (top) raw.push(top);
    });
    return normalizeItemOrder(raw);
  }

  function moveBlockGroup(dir) {
    let items = getOrderedSelectedBlocks();
    if (!items.length) {
      const rangeBlocks = getBlocksFromSelection();
      if (rangeBlocks.length) {
        window.getSelection()?.removeAllRanges();
        setMultiBlocks(rangeBlocks);
        items = getOrderedSelectedBlocks();
      } else {
        const curBlk = getTopBlockInPage(window.getSelection()?.anchorNode);
        if (curBlk) items = [curBlk];
      }
    }
    if (!items.length) return false;

    const allChips = items.every(isInlineChipEl);
    if (allChips && items.length > 0 && selectedBlocks.length > 0) {
      if (dir < 0) {
        const first = items[0];
        let prev = first.previousSibling;
        while (prev && prev.nodeType === Node.TEXT_NODE && !prev.nodeValue.trim() && prev.previousSibling) prev = prev.previousSibling;
        if (prev && !items.includes(prev)) {
          prev.before(...items);
        } else {
          const blk = getTopBlockInPage(first);
          const all = getAllTopBlocks();
          const idx = all.indexOf(blk);
          if (idx > 0) all[idx - 1].append(...items);
        }
      } else {
        const last = items[items.length - 1];
        let next = last.nextSibling;
        while (next && next.nodeType === Node.TEXT_NODE && !next.nodeValue.trim() && next.nextSibling) next = next.nextSibling;
        if (next && !items.includes(next)) {
          next.after(...items);
        } else {
          const blk = getTopBlockInPage(last);
          const all = getAllTopBlocks();
          const idx = all.indexOf(blk);
          if (idx >= 0 && idx < all.length - 1) all[idx + 1].prepend(...items);
        }
      }
      hydrateInlineChips();
      applyMultiSelectionVisuals();
    } else {
      const blocks = getMovableBlockList(items);
      if (!blocks.length) return false;
      const all = getAllTopBlocks();
      if (dir < 0) {
        const idx = all.indexOf(blocks[0]);
        if (idx <= 0) return false;
        all[idx - 1].before(...blocks);
      } else {
        const idx = all.indexOf(blocks[blocks.length - 1]);
        if (idx < 0 || idx >= all.length - 1) return false;
        all[idx + 1].after(...blocks);
      }
      if (selectedBlocks.length) {
        selectedBlocks = blocks;
        applyMultiSelectionVisuals();
      } else {
        blocks.forEach(b => b.classList.add('ios-wiggle'));
        setTimeout(() => {
          blocks.forEach(b => { if (!selectedBlocks.includes(b)) b.classList.remove('ios-wiggle'); });
        }, 420);
      }
      const lastB = blocks[blocks.length - 1];
      if (lastB?.classList.contains('osmium-code-wrap') && !lastB.nextElementSibling) {
        const p = document.createElement('p');
        p.innerHTML = '<br>';
        lastB.after(p);
      }
    }

    paginatePages();
    syncMultiMoveBar();
    items[0]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
    playSound('tap');
    return true;
  }

  document.addEventListener('selectionchange', () => {
    if (!document.getElementById('view-write')?.classList.contains('active')) return;
    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      const r = sel.getRangeAt(0);
      if (writeEditor.contains(r.startContainer) && !r.startContainer.parentElement?.closest?.('.osmium-code-pre')) {
        lastWriteRange = r.cloneRange();
      }
    }
    syncMultiMoveBar();
  });

  writeEditor.addEventListener('mouseup', () => {
    setTimeout(syncMultiMoveBar, 0);
  });

  writeEditor.closest('.write-area')?.addEventListener('scroll', syncMultiMoveBar, { passive: true });

  multiMoveDrag?.addEventListener('mouseenter', () => {
    if (selectedBlocks.length || draggedBlockGroup.length) return;
    const rangeBlocks = getBlocksFromSelection();
    if (!rangeBlocks.length) return;
    previewWiggleItems = rangeBlocks;
    rangeBlocks.forEach(el => el.classList.add('ios-wiggle'));
  });

  multiMoveDrag?.addEventListener('mouseleave', () => {
    if (!draggedBlockGroup.length) clearPreviewWiggle();
  });

  multiMoveDrag?.addEventListener('dragstart', (e) => {
    const group = getOrderedSelectedBlocks().length ? getOrderedSelectedBlocks() : getBlocksFromSelection();
    if (!group.length) {
      e.preventDefault();
      return;
    }
    window.getSelection()?.removeAllRanges();
    setMultiBlocks(group);
    draggedBlockGroup = getOrderedSelectedBlocks();
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/osmium-group', String(draggedBlockGroup.length)); } catch {}
    draggedBlockGroup.forEach(el => el.classList.add('dragging', 'ios-wiggle'));
    if (multiMoveBar) {
      multiMoveBar.style.opacity = '0.25';
      multiMoveBar.style.pointerEvents = 'none';
    }
    defHoverTooltip.classList.remove('open');
  });

  btnMultiUp?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    moveBlockGroup(-1);
  });

  btnMultiDown?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    moveBlockGroup(1);
  });

  btnMultiClear?.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    clearMultiSelection();
  });

  writeEditor.addEventListener('click', (e) => {
    if (skipNextMultiClearClick) {
      skipNextMultiClearClick = false;
      return;
    }
    if (e.target.closest?.('button, select, input, textarea, .osmium-code-actions, a[href]')) return;
    const ctrlToggle = e.ctrlKey || e.metaKey;
    const shiftExtend = e.shiftKey && selectedBlocks.length > 0;
    if (!ctrlToggle && !shiftExtend) {
      if (selectedBlocks.length) clearMultiSelection();
      return;
    }
    const chip = e.target.closest?.('.osmium-def-chip, .osmium-tag, .osmium-attn-badge');
    const blk = chip || getTopBlockInPage(e.target);
    if (!blk) return;
    e.preventDefault();
    e.stopPropagation();
    window.getSelection()?.removeAllRanges();

    if (shiftExtend && lastMultiAnchor && lastMultiAnchor.isConnected) {
      const anchorIsChip = isInlineChipEl(lastMultiAnchor);
      const blkIsChip = isInlineChipEl(blk);
      if (anchorIsChip && blkIsChip) {
        const chips = [...writeEditor.querySelectorAll('.osmium-def-chip, .osmium-tag, .osmium-attn-badge')];
        const a = chips.indexOf(lastMultiAnchor);
        const b = chips.indexOf(blk);
        if (a >= 0 && b >= 0) {
          setMultiBlocks([...selectedBlocks, ...chips.slice(Math.min(a, b), Math.max(a, b) + 1)]);
          playSound('tap');
          return;
        }
      } else {
        const aTop = getTopBlockInPage(lastMultiAnchor);
        const bTop = getTopBlockInPage(blk);
        const all = getAllTopBlocks();
        const a = all.indexOf(aTop);
        const b = all.indexOf(bTop);
        if (a >= 0 && b >= 0) {
          setMultiBlocks(all.slice(Math.min(a, b), Math.max(a, b) + 1));
          playSound('tap');
          return;
        }
      }
    }

    const existsIdx = selectedBlocks.indexOf(blk);
    if (existsIdx >= 0) {
      blk.classList.remove('osmium-multi-selected', 'ios-wiggle');
      if (!isInlineChipEl(blk)) blk.removeAttribute('draggable');
      selectedBlocks.splice(existsIdx, 1);
    } else {
      selectedBlocks.push(blk);
      lastMultiAnchor = blk;
    }
    setMultiBlocks(selectedBlocks);
    playSound('tap');
  }, true);

  function hydrateInlineChips() {
    writeEditor.querySelectorAll('.osmium-def-chip, .osmium-tag, .osmium-attn-badge').forEach(el => {
      el.contentEditable = 'false';
      el.draggable = true;
      if (el.classList.contains('osmium-def-chip') && el.hasAttribute('title')) {
        el.removeAttribute('title');
      }
    });
  }

  writeEditor.addEventListener('dragstart', (e) => {
    const codeHead = e.target.closest?.('.osmium-code-head');
    const hitChip = e.target.closest?.('.osmium-def-chip, .osmium-tag, .osmium-attn-badge');
    const hitMulti = e.target.closest?.('.osmium-multi-selected');
    if (hitMulti && !e.target.closest?.('.osmium-code-actions, select, button') && selectedBlocks.includes(hitMulti)) {
      draggedBlockGroup = getOrderedSelectedBlocks();
      e.dataTransfer.effectAllowed = 'move';
      try { e.dataTransfer.setData('text/osmium-group', String(draggedBlockGroup.length)); } catch {}
      draggedBlockGroup.forEach(el => el.classList.add('dragging', 'ios-wiggle'));
      if (multiMoveBar) {
        multiMoveBar.style.opacity = '0.25';
        multiMoveBar.style.pointerEvents = 'none';
      }
      defHoverTooltip.classList.remove('open');
      return;
    }
    if (codeHead && !e.target.closest?.('.osmium-code-actions, select, button')) {
      const wrap = codeHead.closest('.osmium-code-wrap');
      if (wrap) {
        draggedCodeWrap = wrap;
        e.dataTransfer.effectAllowed = 'move';
        try { e.dataTransfer.setData('text/osmium-block', '1'); } catch {}
        wrap.classList.add('dragging', 'ios-wiggle');
        defHoverTooltip.classList.remove('open');
        return;
      }
    }
    if (!hitChip) return;
    draggedInlineChip = hitChip;
    e.dataTransfer.effectAllowed = 'move';
    try { e.dataTransfer.setData('text/osmium-chip', '1'); } catch {}
    hitChip.classList.add('dragging', 'ios-wiggle');
    defHoverTooltip.classList.remove('open');
  });

  writeEditor.addEventListener('dragover', (e) => {
    if (e.dataTransfer?.types?.includes('Files')) return;
    if (draggedBlockGroup.length) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      clearBlockDropIndicators();
      const allChips = draggedBlockGroup.every(isInlineChipEl);
      if (allChips) {
        const r = document.caretRangeFromPoint?.(e.clientX, e.clientY);
        if (r && writeEditor.contains(r.startContainer)) {
          const host = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
          if (host?.closest('.osmium-page-inner') && !draggedBlockGroup.some(c => c.contains(host)) && !host.closest('[contenteditable="false"]')) {
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(r);
          }
        }
        return;
      }
      const targetPage = e.target.closest?.('.osmium-page-inner') || e.target.closest?.('.osmium-page')?.querySelector('.osmium-page-inner');
      if (!targetPage) return;
      const moveBlocks = getMovableBlockList(draggedBlockGroup);
      let targetBlk = getTopBlockInPage(e.target);
      if (targetBlk && (moveBlocks.includes(targetBlk) || !targetPage.contains(targetBlk))) targetBlk = null;
      if (!targetBlk) targetBlk = [...targetPage.children].find(ch => !moveBlocks.includes(ch) && ch.getBoundingClientRect().bottom >= e.clientY);
      if (!targetBlk) {
        const remaining = [...targetPage.children].filter(ch => !moveBlocks.includes(ch));
        targetBlk = remaining[remaining.length - 1] || null;
      }
      if (targetBlk && !moveBlocks.includes(targetBlk)) {
        const r = targetBlk.getBoundingClientRect();
        targetBlk.classList.add(e.clientY < r.top + r.height / 2 ? 'osmium-block-drop-before' : 'osmium-block-drop-after');
      }
      return;
    }
    if (draggedCodeWrap) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      clearBlockDropIndicators();
      const targetPage = e.target.closest?.('.osmium-page-inner') || e.target.closest?.('.osmium-page')?.querySelector('.osmium-page-inner');
      if (!targetPage) return;
      let targetBlk = e.target.closest?.('.osmium-page-inner > *');
      if (targetBlk && (targetBlk === draggedCodeWrap || !targetPage.contains(targetBlk))) targetBlk = null;
      if (!targetBlk) targetBlk = [...targetPage.children].find(ch => ch !== draggedCodeWrap && ch.getBoundingClientRect().bottom >= e.clientY);
      if (targetBlk && targetBlk !== draggedCodeWrap) {
        const r = targetBlk.getBoundingClientRect();
        targetBlk.classList.add(e.clientY < r.top + r.height / 2 ? 'osmium-block-drop-before' : 'osmium-block-drop-after');
      }
      return;
    }
    if (!draggedInlineChip) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const r = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    if (r && writeEditor.contains(r.startContainer)) {
      const host = r.startContainer.nodeType === 1 ? r.startContainer : r.startContainer.parentElement;
      if (host?.closest('.osmium-page-inner') && !draggedInlineChip.contains(host) && !host.closest('[contenteditable="false"]')) {
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);
      }
    }
  });

  writeEditor.addEventListener('drop', (e) => {
    if (draggedBlockGroup.length) {
      e.preventDefault();
      e.stopPropagation();
      const group = draggedBlockGroup.slice();
      draggedBlockGroup = [];
      clearBlockDropIndicators();
      group.forEach(el => el.classList.remove('dragging'));
      if (multiMoveBar) {
        multiMoveBar.style.opacity = '';
        multiMoveBar.style.pointerEvents = '';
      }
      skipNextMultiClearClick = true;
      setTimeout(() => { skipNextMultiClearClick = false; }, 120);

      const allChips = group.every(isInlineChipEl);
      if (allChips) {
        let dropRange = document.caretRangeFromPoint?.(e.clientX, e.clientY);
        const hitChip = e.target.closest?.('.osmium-def-chip, .osmium-tag, .osmium-attn-badge');
        if (hitChip && !group.includes(hitChip) && writeEditor.contains(hitChip)) {
          const rect = hitChip.getBoundingClientRect();
          dropRange = document.createRange();
          if (e.clientX < rect.left + rect.width / 2) dropRange.setStartBefore(hitChip);
          else dropRange.setStartAfter(hitChip);
          dropRange.collapse(true);
        }
        if (!dropRange || !writeEditor.contains(dropRange.startContainer)) return;
        const dropHost = dropRange.startContainer.nodeType === 1 ? dropRange.startContainer : dropRange.startContainer.parentElement;
        const targetPage = dropHost?.closest('.osmium-page-inner');
        if (!targetPage || group.some(c => c.contains(dropRange.startContainer))) return;
        if (dropHost?.closest('.osmium-code-wrap, .osmium-toc')) return;

        const marker = document.createElement('span');
        marker.dataset.osmiumDrop = '1';
        dropRange.insertNode(marker);
        const frag = document.createDocumentFragment();
        group.forEach((chip, i) => {
          chip.remove();
          frag.appendChild(chip);
          if (i < group.length - 1) frag.appendChild(document.createTextNode('\u00A0'));
        });
        marker.replaceWith(frag);
        const lastChip = group[group.length - 1];
        if (!lastChip.nextSibling || (lastChip.nextSibling.nodeType === Node.TEXT_NODE && !/^\s/.test(lastChip.nextSibling.nodeValue))) {
          lastChip.after(document.createTextNode('\u00A0'));
        }
        hydrateInlineChips();
        setMultiBlocks(group);
      } else {
        const targetPage = e.target.closest?.('.osmium-page-inner') || e.target.closest?.('.osmium-page')?.querySelector('.osmium-page-inner');
        if (!targetPage) return;
        const moveBlocks = getMovableBlockList(group);
        let targetBlk = getTopBlockInPage(e.target);
        if (targetBlk && (moveBlocks.includes(targetBlk) || !targetPage.contains(targetBlk))) targetBlk = null;
        if (!targetBlk) targetBlk = [...targetPage.children].find(ch => !moveBlocks.includes(ch) && ch.getBoundingClientRect().bottom >= e.clientY);
        if (!targetBlk) {
          const remaining = [...targetPage.children].filter(ch => !moveBlocks.includes(ch));
          targetBlk = remaining[remaining.length - 1] || null;
        }
        if (targetBlk && !moveBlocks.includes(targetBlk) && targetPage.contains(targetBlk)) {
          const r = targetBlk.getBoundingClientRect();
          if (e.clientY < r.top + r.height / 2) targetBlk.before(...moveBlocks);
          else targetBlk.after(...moveBlocks);
        } else {
          targetPage.append(...moveBlocks);
        }
        const lastB = moveBlocks[moveBlocks.length - 1];
        if (lastB?.classList.contains('osmium-code-wrap') && !lastB.nextElementSibling) {
          const p = document.createElement('p');
          p.innerHTML = '<br>';
          lastB.after(p);
        }
        setMultiBlocks(moveBlocks);
      }

      paginatePages();
      syncMultiMoveBar();
      pushHistorySnapshot(true);
      writeEditor.dispatchEvent(new Event('input'));
      playSound('tap');
      return;
    }
    if (draggedCodeWrap) {
      e.preventDefault();
      e.stopPropagation();
      const wrap = draggedCodeWrap;
      wrap.classList.remove('dragging', 'ios-wiggle');
      draggedCodeWrap = null;
      clearBlockDropIndicators();

      const targetPage = e.target.closest?.('.osmium-page-inner') || e.target.closest?.('.osmium-page')?.querySelector('.osmium-page-inner');
      if (!targetPage) return;
      let targetBlk = e.target.closest?.('.osmium-page-inner > *');
      if (targetBlk === wrap) return;
      if (!targetBlk) targetBlk = [...targetPage.children].find(ch => ch !== wrap && ch.getBoundingClientRect().bottom >= e.clientY) || targetPage.lastElementChild;

      if (targetBlk && targetBlk !== wrap && targetPage.contains(targetBlk)) {
        const r = targetBlk.getBoundingClientRect();
        if (e.clientY < r.top + r.height / 2) targetBlk.before(wrap);
        else targetBlk.after(wrap);
      } else {
        targetPage.appendChild(wrap);
      }
      if (!wrap.nextElementSibling) {
        const p = document.createElement('p');
        p.innerHTML = '<br>';
        wrap.after(p);
      }
      const pre = wrap.querySelector('.osmium-code-pre');
      if (pre) placeCaretAtStart(pre);
      paginatePages();
      pushHistorySnapshot(true);
      writeEditor.dispatchEvent(new Event('input'));
      playSound('tap');
      return;
    }
    if (!draggedInlineChip) return;
    e.preventDefault();
    e.stopPropagation();
    const chip = draggedInlineChip;
    chip.classList.remove('dragging', 'ios-wiggle');
    draggedInlineChip = null;

    let dropRange = document.caretRangeFromPoint?.(e.clientX, e.clientY);
    const hitChip = e.target.closest?.('.osmium-def-chip, .osmium-tag, .osmium-attn-badge');
    if (hitChip && hitChip !== chip && writeEditor.contains(hitChip)) {
      const rect = hitChip.getBoundingClientRect();
      dropRange = document.createRange();
      if (e.clientX < rect.left + rect.width / 2) dropRange.setStartBefore(hitChip);
      else dropRange.setStartAfter(hitChip);
      dropRange.collapse(true);
    }

    if (!dropRange || !writeEditor.contains(dropRange.startContainer)) return;
    const targetPage = (dropRange.startContainer.nodeType === 1 ? dropRange.startContainer : dropRange.startContainer.parentElement)?.closest('.osmium-page-inner');
    if (!targetPage || chip.contains(dropRange.startContainer)) return;
    if ((dropRange.startContainer.nodeType === 1 ? dropRange.startContainer : dropRange.startContainer.parentElement)?.closest('.osmium-code-wrap, .osmium-toc')) return;

    const marker = document.createElement('span');
    marker.dataset.osmiumDrop = '1';
    dropRange.insertNode(marker);
    chip.remove();
    marker.replaceWith(chip);

    if (!chip.nextSibling || (chip.nextSibling.nodeType === Node.TEXT_NODE && !/^\s/.test(chip.nextSibling.nodeValue))) {
      chip.after(document.createTextNode('\u00A0'));
    }
    const sel = window.getSelection();
    const afterRange = document.createRange();
    if (chip.nextSibling && chip.nextSibling.nodeType === Node.TEXT_NODE) {
      afterRange.setStart(chip.nextSibling, Math.min(1, chip.nextSibling.length));
    } else {
      afterRange.setStartAfter(chip);
    }
    afterRange.collapse(true);
    targetPage.focus();
    sel.removeAllRanges();
    sel.addRange(afterRange);

    hydrateInlineChips();
    paginatePages();
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
    playSound('tap');
  });

  document.addEventListener('dragend', () => {
    clearBlockDropIndicators();
    if (multiMoveBar) {
      multiMoveBar.style.opacity = '';
      multiMoveBar.style.pointerEvents = '';
    }
    if (draggedBlockGroup.length) {
      draggedBlockGroup.forEach(el => el.classList.remove('dragging'));
      draggedBlockGroup = [];
      applyMultiSelectionVisuals();
      syncMultiMoveBar();
    }
    if (draggedCodeWrap) {
      draggedCodeWrap.classList.remove('dragging', 'ios-wiggle');
      draggedCodeWrap = null;
    }
    if (draggedInlineChip) {
      draggedInlineChip.classList.remove('dragging', 'ios-wiggle');
      draggedInlineChip = null;
    }
  });

  writeEditor.addEventListener('mouseover', (e) => {
    const chip = e.target.closest('.osmium-def-chip');
    if (!chip || draggedInlineChip) return;
    if (chip.hasAttribute('title')) chip.removeAttribute('title');
    defTooltipWord.textContent = chip.textContent;
    defTooltipBody.textContent = (chip.getAttribute('data-def') || 'Double-cliquez pour modifier la définition').replace(/\r\n/g, '\n');
    defHoverTooltip.classList.add('open');
    const r = chip.getBoundingClientRect();
    const tw = defHoverTooltip.offsetWidth || 320;
    const th = defHoverTooltip.offsetHeight || 72;
    const left = Math.max(12, Math.min(window.innerWidth - tw - 12, r.left));
    const top = r.top >= th + 18
      ? r.top - th - 8
      : Math.min(window.innerHeight - th - 12, r.bottom + 8);
    defHoverTooltip.style.left = `${Math.round(left)}px`;
    defHoverTooltip.style.top = `${Math.round(Math.max(12, top))}px`;
  });

  writeEditor.addEventListener('mouseout', (e) => {
    if (e.target.closest('.osmium-def-chip')) defHoverTooltip.classList.remove('open');
  });

  writeEditor.addEventListener('dblclick', (e) => {
    const chip = e.target.closest('.osmium-def-chip');
    if (chip) {
      e.preventDefault();
      openDefModal(chip);
    }
  });

  function openDefModal(chip = null) {
    editingDefChip = chip;
    if (chip) {
      savedDefRange = null;
      defWordInput.value = chip.textContent;
      defTextInput.value = (chip.getAttribute('data-def') || '').replace(/\r\n/g, '\n');
    } else {
      const sel = window.getSelection();
      const range = sel && sel.rangeCount ? sel.getRangeAt(0) : null;
      const liveInWrite = range && writeEditor.contains(range.startContainer) ? range.cloneRange() : null;
      const cachedInWrite = (!liveInWrite && lastWriteRange && writeEditor.contains(lastWriteRange.startContainer)) ? lastWriteRange.cloneRange() : null;
      savedDefRange = liveInWrite || cachedInWrite;
      defWordInput.value = sel && !sel.isCollapsed && liveInWrite ? sel.toString().trim() : '';
      defTextInput.value = '';
    }
    defModal.classList.add('open');
    (defWordInput.value ? defTextInput : defWordInput).focus();
  }

  document.getElementById('btnDefCancel').addEventListener('click', () => {
    savedDefRange = null;
    editingDefChip = null;
    defModal.classList.remove('open');
  });
  document.getElementById('btnDefSave').addEventListener('click', () => {
    const word = defWordInput.value.trim() || 'Terme';
    const def = defTextInput.value.replace(/\r\n/g, '\n').trim() || 'Définition...';
    defModal.classList.remove('open');
    if (editingDefChip) {
      editingDefChip.textContent = word;
      editingDefChip.setAttribute('data-def', def);
      editingDefChip.removeAttribute('title');
      editingDefChip.contentEditable = 'false';
      editingDefChip.draggable = true;
      editingDefChip = null;
      pushHistorySnapshot(true);
      writeEditor.dispatchEvent(new Event('input'));
    } else {
      const chip = document.createElement('span');
      chip.className = 'osmium-def-chip';
      chip.contentEditable = 'false';
      chip.draggable = true;
      chip.setAttribute('data-def', def);
      chip.textContent = word;
      const space = document.createTextNode('\u00A0');

      const sel = window.getSelection();
      if (savedDefRange && writeEditor.contains(savedDefRange.startContainer)) {
        const targetPage = (savedDefRange.startContainer.nodeType === 1 ? savedDefRange.startContainer : savedDefRange.startContainer.parentElement)?.closest('.osmium-page-inner');
        if (targetPage) { lastFocusedPage = targetPage; targetPage.focus(); }
        sel.removeAllRanges();
        sel.addRange(savedDefRange);
        if (!savedDefRange.collapsed) savedDefRange.deleteContents();
        savedDefRange.insertNode(space);
        savedDefRange.insertNode(chip);
        const nr = document.createRange();
        nr.setStart(space, 1);
        nr.collapse(true);
        sel.removeAllRanges();
        sel.addRange(nr);
      } else {
        focusWriteEditor();
        const curSel = window.getSelection();
        if (curSel && curSel.rangeCount) {
          const r = curSel.getRangeAt(0);
          r.insertNode(space);
          r.insertNode(chip);
          const nr = document.createRange();
          nr.setStart(space, 1);
          nr.collapse(true);
          curSel.removeAllRanges();
          curSel.addRange(nr);
        }
      }
      savedDefRange = null;
      pushHistorySnapshot(true);
      writeEditor.dispatchEvent(new Event('input'));
    }
    playSound('script');
  });

  function insertDefinitionBlock() {
    openDefModal(null);
  }

  function insertPageBreak() {
    jumpToOrCreateNextPage();
  }

  function insertInlineTag() {
    focusWriteEditor();
    document.execCommand('insertHTML', false, '<span class="osmium-tag" contenteditable="false" draggable="true" data-color="iris" title="Cliquer pour changer la couleur · Glisser pour déplacer">Étiquette</span>&nbsp;');
    hydrateInlineChips();
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
  }

  function insertTwoColumns() {
    focusWriteEditor();
    document.execCommand('insertHTML', false, '<div class="osmium-cols-2"><div class="osmium-col-pane"><strong>Colonne 1</strong><p>Texte ici...</p></div><div class="osmium-col-pane"><strong>Colonne 2</strong><p>Texte ici...</p></div></div><p><br></p>');
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
  }

  // --- Syntax-Highlighted Code Block Engine (Low-RAM Single-Pass Scanner) ---
  const CODE_KWS = {
    js: new Set(['const','let','var','function','return','if','else','for','while','do','switch','case','break','continue','default','class','extends','new','import','from','export','async','await','try','catch','finally','throw','typeof','instanceof','in','of','yield','this','super']),
    py: new Set(['def','class','return','if','elif','else','for','while','break','continue','pass','import','from','as','with','try','except','finally','raise','yield','lambda','async','await','in','is','not','and','or','global','nonlocal','del','self']),
    cs: new Set(['using','namespace','class','struct','interface','enum','record','public','private','protected','internal','static','readonly','const','void','var','int','string','bool','double','float','decimal','long','async','await','return','if','else','for','foreach','while','switch','case','break','new','try','catch','finally','throw','this','base','override','virtual']),
    sql: new Set(['select','from','where','insert','into','values','update','set','delete','create','table','alter','drop','join','inner','left','right','on','group','by','order','having','limit','as','and','or','not','in','is','like','distinct','count','sum','avg']),
    bash: new Set(['if','then','else','elif','fi','for','in','do','done','while','case','esac','function','return','export','local','echo','exit','cd','ls','grep','git','npm','dotnet','python','sudo'])
  };
  const CODE_TYPES = new Set(['Array','Object','String','Number','Boolean','Promise','Map','Set','Math','Console','Task','List','Dictionary','DateTime','JsonDocument','Exception','Window','Document','Element','HTMLElement']);
  const CODE_LITS = new Set(['true','false','null','undefined','NaN','Infinity','None','True','False']);

  function detectCodeLang(code) {
    const s = String(code || '');
    if (/^\s*[{[]/.test(s) && /"\w+"\s*:/.test(s)) return 'json';
    if (/<\/?[a-zA-Z][\w:-]*[\s>]/.test(s) && /<\/[a-zA-Z]|\/>/.test(s)) return 'html';
    if (/(?:^|\n)\s*(?:def\s+\w+|elif\s+|from\s+\w+\s+import\s+|print\s*\()/.test(s)) return 'py';
    if (/\b(?:namespace|using\s+System|public\s+(?:class|static|async)|Console\.Write|var\s+\w+\s*=)/.test(s) && !/const\s+\w+\s*=/.test(s)) return 'cs';
    if (/\b(?:SELECT|INSERT\s+INTO|UPDATE|CREATE\s+TABLE|WHERE|INNER\s+JOIN|ORDER\s+BY)\b/i.test(s)) return 'sql';
    if (/(?:^|\n)\s*[.#@]?[\w-]+\s*\{[^}]*:[^}]*\}/.test(s)) return 'css';
    if (/(?:^|\n)\s*(?:#!\/bin|echo\s+|Write-Host|\$[A-Za-z_]\w*\s*=|git\s+|dotnet\s+)/.test(s)) return 'bash';
    return 'js';
  }

  function tokenizeCodeHtml(raw, lang = 'auto') {
    const clean = String(raw || '').replace(/\r\n?/g, '\n');
    const eff = (!lang || lang === 'auto') ? detectCodeLang(clean) : lang;
    let html = '';

    if (eff === 'html') {
      const rx = /(<!--[\s\S]*?-->)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(<\/?[A-Za-z][\w:-]*|\/>|>)|([ \t]+)([A-Za-z_:][\w:.-]*)(\s*=)/g;
      let last = 0, m;
      while ((m = rx.exec(clean)) !== null) {
        if (m.index > last) html += escapeHtml(clean.slice(last, m.index));
        if (m[1]) html += `<span class="tok-cm">${escapeHtml(m[1])}</span>`;
        else if (m[2]) html += `<span class="tok-str">${escapeHtml(m[2])}</span>`;
        else if (m[3]) html += `<span class="tok-tag">${escapeHtml(m[3])}</span>`;
        else if (m[5]) html += `${escapeHtml(m[4])}<span class="tok-attr">${escapeHtml(m[5])}</span><span class="tok-op">${escapeHtml(m[6])}</span>`;
        last = rx.lastIndex;
      }
      if (last < clean.length) html += escapeHtml(clean.slice(last));
    } else if (eff === 'css') {
      const rx = /(\/\*[\s\S]*?\*\/)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|pt|em|rem|mm|vh|vw|%|deg|s|ms)?\b)|(@[a-zA-Z-]+|!important)|([a-zA-Z-]+(?=\s*:))|([.#][a-zA-Z_-][\w-]*)/g;
      let last = 0, m;
      while ((m = rx.exec(clean)) !== null) {
        if (m.index > last) html += escapeHtml(clean.slice(last, m.index));
        if (m[1]) html += `<span class="tok-cm">${escapeHtml(m[1])}</span>`;
        else if (m[2]) html += `<span class="tok-str">${escapeHtml(m[2])}</span>`;
        else if (m[3]) html += `<span class="tok-num">${escapeHtml(m[3])}</span>`;
        else if (m[4]) html += `<span class="tok-kw">${escapeHtml(m[4])}</span>`;
        else if (m[5]) html += `<span class="tok-prop">${escapeHtml(m[5])}</span>`;
        else if (m[6]) html += `<span class="tok-tag">${escapeHtml(m[6])}</span>`;
        last = rx.lastIndex;
      }
      if (last < clean.length) html += escapeHtml(clean.slice(last));
    } else {
      const rx = /(\/\*[\s\S]*?\*\/)|(\/\/[^\n]*|--[^\n]*|#[^\n]*)|(`(?:\\.|[^`\\])*`|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(@[A-Za-z_]\w*|\$[A-Za-z_]\w*)|(\b(?:0x[\da-fA-F_]+|0b[01_]+|\d[\d_]*(?:\.[\d_]+)?(?:[eE][+-]?\d+)?[fFdDlLmM]?)\b)|(\b[A-Za-z_$][\w$]*\b)([ \t]*\()?|([=+\-*/<>!&|^~?:%]+)/g;
      const kws = CODE_KWS[eff] || CODE_KWS.js;
      let last = 0, m;
      while ((m = rx.exec(clean)) !== null) {
        if (m.index > last) html += escapeHtml(clean.slice(last, m.index));
        if (m[1]) html += `<span class="tok-cm">${escapeHtml(m[1])}</span>`;
        else if (m[2]) {
          if (eff === 'cs' && /^#(?:if|elif|else|endif|region|endregion|define|undef|pragma|nullable)\b/i.test(m[2])) {
            html += `<span class="tok-kw">${escapeHtml(m[2])}</span>`;
          } else {
            html += `<span class="tok-cm">${escapeHtml(m[2])}</span>`;
          }
        } else if (m[3]) {
          if (eff === 'json' && /^\s*:/.test(clean.slice(rx.lastIndex))) html += `<span class="tok-prop">${escapeHtml(m[3])}</span>`;
          else html += `<span class="tok-str">${escapeHtml(m[3])}</span>`;
        } else if (m[4]) html += `<span class="tok-var">${escapeHtml(m[4])}</span>`;
        else if (m[5]) html += `<span class="tok-num">${escapeHtml(m[5])}</span>`;
        else if (m[6]) {
          const w = m[6];
          const wLow = eff === 'sql' ? w.toLowerCase() : w;
          const tailParen = m[7] ? escapeHtml(m[7]) : '';
          if (kws.has(wLow)) html += `<span class="tok-kw">${escapeHtml(w)}</span>${tailParen}`;
          else if (CODE_LITS.has(w)) html += `<span class="tok-num">${escapeHtml(w)}</span>${tailParen}`;
          else if (CODE_TYPES.has(w) || /^[A-Z][A-Za-z0-9_]{1,}$/.test(w)) html += `<span class="tok-type">${escapeHtml(w)}</span>${tailParen}`;
          else if (m[7]) html += `<span class="tok-fn">${escapeHtml(w)}</span>${tailParen}`;
          else html += `${escapeHtml(w)}${tailParen}`;
        } else if (m[8]) html += `<span class="tok-op">${escapeHtml(m[8])}</span>`;
        last = rx.lastIndex;
      }
      if (last < clean.length) html += escapeHtml(clean.slice(last));
    }

    if (clean.length === 0 || clean.endsWith('\n')) html += '<br class="osmium-code-eol">';
    return html;
  }

  function extractCodeText(preEl) {
    if (!preEl) return '';
    let out = '';
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) { out += node.nodeValue; return; }
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.tagName === 'BR') {
        if (!node.classList.contains('osmium-code-eol')) out += '\n';
        return;
      }
      const isLineBox = node !== preEl && (node.tagName === 'DIV' || node.tagName === 'P');
      if (isLineBox && out.length > 0 && !out.endsWith('\n')) out += '\n';
      for (const ch of node.childNodes) walk(ch);
    };
    walk(preEl);
    return out.replace(/\u200B/g, '');
  }

  function measureCodeCaret(preEl) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !preEl.contains(sel.anchorNode)) return null;
    const range = sel.getRangeAt(0);
    let count = 0;
    let found = false;
    const countNodeChars = (n) => {
      if (n.nodeType === Node.TEXT_NODE) count += n.nodeValue.length;
      else if (n.nodeType === Node.ELEMENT_NODE) {
        if (n.tagName === 'BR') { if (!n.classList.contains('osmium-code-eol')) count += 1; }
        else for (const ch of n.childNodes) countNodeChars(ch);
      }
    };
    const walk = (node) => {
      if (found) return;
      if (node === range.startContainer) {
        if (node.nodeType === Node.TEXT_NODE) {
          count += range.startOffset;
          found = true;
          return;
        }
        const limit = Math.min(range.startOffset, node.childNodes.length);
        for (let i = 0; i < limit; i++) countNodeChars(node.childNodes[i]);
        found = true;
        return;
      }
      if (node.nodeType === Node.TEXT_NODE) count += node.nodeValue.length;
      else if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.tagName === 'BR') { if (!node.classList.contains('osmium-code-eol')) count += 1; }
        else for (const ch of node.childNodes) { walk(ch); if (found) return; }
      }
    };
    walk(preEl);
    return found ? count : null;
  }

  function restoreCodeCaret(preEl, targetOffset) {
    if (targetOffset === null || targetOffset === undefined) return;
    let rem = targetOffset;
    const sel = window.getSelection();
    const walk = (node) => {
      if (node.nodeType === Node.TEXT_NODE) {
        const len = node.nodeValue.length;
        if (rem <= len) {
          const r = document.createRange();
          r.setStart(node, Math.max(0, rem));
          r.collapse(true);
          sel.removeAllRanges();
          sel.addRange(r);
          return true;
        }
        rem -= len;
        return false;
      }
      if (node.nodeType === Node.ELEMENT_NODE) {
        if (node.tagName === 'BR' && !node.classList.contains('osmium-code-eol')) {
          if (rem === 0) {
            const r = document.createRange();
            r.setStartBefore(node);
            r.collapse(true);
            sel.removeAllRanges();
            sel.addRange(r);
            return true;
          }
          rem -= 1;
          return false;
        }
        for (const ch of node.childNodes) {
          if (walk(ch)) return true;
        }
      }
      return false;
    };
    if (!walk(preEl)) {
      const r = document.createRange();
      const eol = preEl.querySelector('.osmium-code-eol');
      if (eol) r.setStartBefore(eol);
      else { r.selectNodeContents(preEl); r.collapse(false); }
      r.collapse(true);
      sel.removeAllRanges();
      sel.addRange(r);
    }
  }

  function highlightCodeBlock(preEl) {
    if (!preEl || !preEl.classList.contains('osmium-code-pre')) return;
    const wrap = preEl.closest('.osmium-code-wrap');
    const lang = wrap?.dataset?.lang || 'auto';
    const raw = extractCodeText(preEl);
    const caret = measureCodeCaret(preEl);
    const nextHtml = tokenizeCodeHtml(raw, lang);
    if (preEl.innerHTML !== nextHtml) {
      preEl.innerHTML = nextHtml;
      if (caret !== null) restoreCodeCaret(preEl, caret);
    }
  }

  const CODE_COPY_SVG = '<svg viewBox="0 0 24 24"><rect x="9" y="9" width="13" height="13" rx="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';
  const CODE_CHECK_SVG = '<svg viewBox="0 0 24 24"><polyline points="20 6 9 17 4 12"></polyline></svg>';

  function selectCodeBlockAll(preEl) {
    if (!preEl) return false;
    preEl.focus();
    const r = document.createRange();
    r.setStart(preEl, 0);
    const eol = preEl.querySelector('.osmium-code-eol');
    if (eol) r.setEndBefore(eol);
    else r.setEnd(preEl, preEl.childNodes.length);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(r);
    return true;
  }

  function buildCodeHeadHtml(langVal = 'auto', sizeVal = '9pt') {
    const langs = [['auto','Auto'],['js','JS / TS'],['py','Python'],['cs','C# / Java'],['html','HTML'],['css','CSS'],['sql','SQL'],['bash','Bash / PS'],['json','JSON']];
    const sizes = ['7pt','8pt','9pt','10pt','11pt','12pt','14pt','16pt'];
    const opts = langs.map(([v, l]) => `<option value="${v}"${v === langVal ? ' selected' : ''}>${l}</option>`).join('');
    const sOpts = sizes.map(s => `<option value="${s}"${s === sizeVal ? ' selected' : ''}>${s.replace('pt', ' pt')}</option>`).join('');
    return `<div class="osmium-code-dots" aria-hidden="true"><span class="osmium-dot-r"></span><span class="osmium-dot-y"></span><span class="osmium-dot-g"></span></div><div class="osmium-code-actions"><select class="osmium-code-size" title="Taille du code">${sOpts}</select><select class="osmium-code-lang" title="Langage">${opts}</select><button type="button" class="osmium-code-copy" title="Copier le code" aria-label="Copier le code">${CODE_COPY_SVG}</button></div>`;
  }

  function setCodeBlockSize(preEl, pt) {
    if (!preEl) return;
    const size = pt || '9pt';
    const wrap = preEl.closest('.osmium-code-wrap');
    if (wrap) {
      wrap.dataset.size = size;
      const sizeSel = wrap.querySelector('.osmium-code-size');
      if (sizeSel) {
        if (![...sizeSel.options].some(o => o.value === size)) {
          const opt = document.createElement('option');
          opt.value = size; opt.textContent = size.replace('pt', ' pt');
          sizeSel.appendChild(opt);
        }
        sizeSel.value = size;
        [...sizeSel.options].forEach(o => { o.selected = (o.value === size); });
      }
    }
    preEl.style.fontSize = size;
  }

  function hydrateCodeBlocks() {
    writeEditor.querySelectorAll('.osmium-code-wrap').forEach(wrap => {
      const lang = wrap.dataset.lang || 'auto';
      const size = wrap.dataset.size || wrap.querySelector('.osmium-code-pre')?.style?.fontSize || '9pt';
      wrap.dataset.size = size;
      const head = wrap.querySelector('.osmium-code-head');
      if (head && (!head.querySelector('.osmium-code-dots') || !head.querySelector('.osmium-code-actions') || !head.querySelector('.osmium-code-size'))) {
        head.innerHTML = buildCodeHeadHtml(lang, size);
      }
      if (head) head.draggable = true;
      const copyBtn = wrap.querySelector('.osmium-code-copy');
      if (copyBtn && !copyBtn.querySelector('svg')) copyBtn.innerHTML = CODE_COPY_SVG;
      const sel = wrap.querySelector('.osmium-code-lang');
      if (sel) {
        sel.value = lang;
        [...sel.options].forEach(o => { o.selected = (o.value === lang); });
      }
      const pre = wrap.querySelector('.osmium-code-pre');
      if (pre) {
        pre.contentEditable = 'true';
        pre.spellcheck = false;
        setCodeBlockSize(pre, size);
        highlightCodeBlock(pre);
      }
    });
  }

  function insertCodeBlock(initialLang = 'auto') {
    focusWriteEditor();
    const sel = window.getSelection();
    const curPre = sel?.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement)?.closest('.osmium-code-pre');
    if (curPre) return;

    let sample = '';
    if (sel && !sel.isCollapsed) {
      sample = sel.toString().replace(/\r\n?/g, '\n');
      sel.getRangeAt(0).deleteContents();
    } else {
      sample = '# Exemple\nfunction hello(name) {\n  return `Bonjour ${name}`;\n}';
    }
    const html = `<div class="osmium-code-wrap" data-lang="${initialLang}" data-size="9pt"><div class="osmium-code-head" contenteditable="false">${buildCodeHeadHtml(initialLang, '9pt')}</div><pre class="osmium-code-pre" contenteditable="true" spellcheck="false" style="font-size:9pt">${tokenizeCodeHtml(sample, initialLang)}</pre></div><p><br></p>`;

    const blk = sel?.anchorNode && (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement)?.closest('h1,h2,h3,p,blockquote');
    if (blk && writeEditor.contains(blk) && !blk.textContent.trim()) {
      const tmp = document.createElement('div');
      tmp.innerHTML = html;
      const frag = document.createDocumentFragment();
      const wrapEl = tmp.firstElementChild;
      while (tmp.firstChild) frag.appendChild(tmp.firstChild);
      blk.replaceWith(frag);
      const pre = wrapEl?.querySelector('.osmium-code-pre');
      if (pre) { pre.focus(); restoreCodeCaret(pre, sample.length); }
    } else {
      document.execCommand('insertHTML', false, html);
      const wraps = writeEditor.querySelectorAll('.osmium-code-wrap');
      const lastPre = wraps[wraps.length - 1]?.querySelector('.osmium-code-pre');
      if (lastPre) { lastPre.focus(); restoreCodeCaret(lastPre, sample.length); }
    }
    hydrateCodeBlocks();
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
  }

  writeEditor.addEventListener('change', (e) => {
    const langSel = e.target.closest?.('.osmium-code-lang');
    if (langSel) {
      const wrap = langSel.closest('.osmium-code-wrap');
      if (wrap) {
        wrap.dataset.lang = langSel.value;
        [...langSel.options].forEach(o => { o.selected = (o.value === langSel.value); });
        const pre = wrap.querySelector('.osmium-code-pre');
        if (pre) {
          highlightCodeBlock(pre);
          pre.focus();
        }
        pushHistorySnapshot(true);
        writeEditor.dispatchEvent(new Event('input'));
      }
      return;
    }
    const sizeSel = e.target.closest?.('.osmium-code-size');
    if (sizeSel) {
      const wrap = sizeSel.closest('.osmium-code-wrap');
      const pre = wrap?.querySelector('.osmium-code-pre');
      if (pre) {
        setCodeBlockSize(pre, sizeSel.value);
        paginatePages();
        pushHistorySnapshot(true);
        writeEditor.dispatchEvent(new Event('input'));
        pre.focus();
      }
    }
  });

  const ATTN_ICON_SVG = '<svg viewBox="0 0 24 24"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"></path><line x1="12" y1="9" x2="12" y2="13"></line><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>';

  function insertAttentionIcon() {
    focusWriteEditor();
    document.execCommand('insertHTML', false, `<span class="osmium-attn-badge" contenteditable="false" draggable="true" title="Attention">${ATTN_ICON_SVG}</span>&nbsp;`);
    hydrateInlineChips();
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
  }

  function createAttentionBoxEl() {
    const box = document.createElement('div');
    box.className = 'osmium-callout callout-warn';
    const iconSpan = document.createElement('span');
    iconSpan.className = 'osmium-callout-title';
    iconSpan.contentEditable = 'false';
    iconSpan.innerHTML = ATTN_ICON_SVG;
    box.appendChild(iconSpan);
    return { box, iconSpan };
  }

  function focusInsideAttentionBox(box, iconSpan, firstMoved = null) {
    const sel = window.getSelection();
    if (!sel) return;
    if (firstMoved) {
      placeCaretBeforeMovedNode(firstMoved, box);
      return;
    }
    [...box.childNodes].forEach(ch => { if (ch !== iconSpan) ch.remove(); });
    const zw = document.createTextNode('\u200B');
    box.appendChild(zw);
    const r = document.createRange();
    r.setStart(zw, 1);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function normalizeCalloutContent(callout) {
    if (!callout || !callout.isConnected) return;
    const sel = window.getSelection();
    const walker = document.createTreeWalker(callout, NodeFilter.SHOW_TEXT);
    let t;
    while ((t = walker.nextNode())) {
      if (t.nodeValue.includes('\u200B')) {
        const clean = t.nodeValue.replace(/\u200B/g, '');
        if (clean.length > 0) {
          const isCur = sel && sel.rangeCount && sel.getRangeAt(0).startContainer === t;
          const oldOff = isCur ? sel.getRangeAt(0).startOffset : 0;
          const removedBefore = isCur ? (t.nodeValue.slice(0, oldOff).match(/\u200B/g) || []).length : 0;
          t.nodeValue = clean;
          if (isCur) {
            const nr = document.createRange();
            nr.setStart(t, Math.max(0, Math.min(clean.length, oldOff - removedBefore)));
            nr.collapse(true);
            sel.removeAllRanges();
            sel.addRange(nr);
          }
        }
      }
    }
    while (callout.lastChild?.nodeName === 'BR') {
      const prev = callout.lastChild.previousSibling;
      if (!prev || prev.nodeName === 'BR' || prev.classList?.contains('osmium-callout-title')) break;
      if (prev.nodeType === Node.TEXT_NODE && !prev.nodeValue.replace(/[\u200B\s]/g, '')) break;
      callout.lastChild.remove();
    }
  }

  function insertAttentionCallout() {
    const sel = window.getSelection();
    const hadSel = !!(sel && sel.rangeCount && writeEditor.contains(sel.getRangeAt(0).startContainer));
    focusWriteEditor();
    if (!hadSel && lastWriteRange && writeEditor.contains(lastWriteRange.startContainer)) {
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(lastWriteRange);
    }
    const curSel = window.getSelection();
    const range = curSel && curSel.rangeCount ? curSel.getRangeAt(0) : null;
    const host = range ? (range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement) : null;
    const blk = range && writeEditor.contains(range.startContainer) ? getTopBlockInPage(range.startContainer) : null;
    if (!blk || host?.closest?.('.osmium-code-pre, pre, code, .osmium-callout')) {
      const { box, iconSpan } = createAttentionBoxEl();
      const page = getActivePage();
      if (page) {
        page.appendChild(box);
        const p = document.createElement('p');
        p.innerHTML = '<br>';
        box.after(p);
        focusInsideAttentionBox(box, iconSpan);
      }
      paginatePages();
      pushHistorySnapshot(true);
      writeEditor.dispatchEvent(new Event('input'));
      playSound('script');
      return;
    }
    pushHistorySnapshot(true);
    const { box, iconSpan } = createAttentionBoxEl();
    let firstMoved = null;
    if (isBlankEditorBlock(blk)) {
      blk.replaceWith(box);
    } else if (['P', 'DIV', 'H1', 'H2', 'H3'].includes(blk.tagName) && !blk.className) {
      const tailRange = document.createRange();
      tailRange.setStart(range.startContainer, range.startOffset);
      tailRange.setEnd(blk, blk.childNodes.length);
      const tailFrag = tailRange.extractContents();
      if (tailFrag.firstChild?.nodeType === Node.TEXT_NODE) {
        tailFrag.firstChild.nodeValue = tailFrag.firstChild.nodeValue.replace(/^[\u200B\s\u00A0]+/, '');
        if (!tailFrag.firstChild.nodeValue) tailFrag.firstChild.remove();
      }
      while (tailFrag.lastChild && (tailFrag.lastChild.nodeName === 'BR' || (tailFrag.lastChild.nodeType === Node.TEXT_NODE && !tailFrag.lastChild.nodeValue.replace(/[\u200B\s\u00A0]/g, '')))) {
        tailFrag.lastChild.remove();
      }
      const hasHead = !!(blk.textContent.replace(/[\u200B\s\u00A0]/g, '') || blk.querySelector('img,.osmium-def-chip,.osmium-tag,.osmium-attn-badge'));
      const hasTail = !!(tailFrag.textContent.replace(/[\u200B\s\u00A0]/g, '') || tailFrag.querySelector('img,.osmium-def-chip,.osmium-tag,.osmium-attn-badge'));
      if (hasTail) {
        firstMoved = tailFrag.firstChild;
        box.appendChild(tailFrag);
      }
      if (hasHead) blk.after(box);
      else blk.replaceWith(box);
    } else {
      blk.after(box);
    }
    if (!box.nextElementSibling) {
      const p = document.createElement('p');
      p.innerHTML = '<br>';
      box.after(p);
    }
    focusInsideAttentionBox(box, iconSpan, firstMoved);
    paginatePages();
    updateWriteMetrics();
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
    playSound('script');
  }

  function replaceRangeWithAttnBox(textNode, start, end) {
    const blk = getTopBlockInPage(textNode);
    const host = textNode.parentElement;
    if (!blk || !['P', 'DIV', 'H1', 'H2', 'H3'].includes(blk.tagName) || blk.className || host?.closest?.('td, th, li, .osmium-formula-box, .osmium-check-row, .osmium-callout')) {
      replaceRangeWithAttnBadge(textNode, start, end);
      return;
    }
    pushHistorySnapshot(true);
    const tailRange = document.createRange();
    tailRange.setStart(textNode, end);
    tailRange.setEnd(blk, blk.childNodes.length);
    const tailFrag = tailRange.extractContents();
    if (tailFrag.firstChild?.nodeType === Node.TEXT_NODE) {
      tailFrag.firstChild.nodeValue = tailFrag.firstChild.nodeValue.replace(/^[\u200B\s\u00A0]+/, '');
      if (!tailFrag.firstChild.nodeValue) tailFrag.firstChild.remove();
    }
    while (tailFrag.lastChild && (tailFrag.lastChild.nodeName === 'BR' || (tailFrag.lastChild.nodeType === Node.TEXT_NODE && !tailFrag.lastChild.nodeValue.replace(/[\u200B]/g, '')))) {
      tailFrag.lastChild.remove();
    }

    const delRange = document.createRange();
    delRange.setStart(textNode, start);
    delRange.setEnd(textNode, Math.min(end, textNode.length));
    delRange.deleteContents();

    while (blk.lastChild && (blk.lastChild.nodeName === 'BR' || (blk.lastChild.nodeType === Node.TEXT_NODE && !blk.lastChild.nodeValue.replace(/[\u200B\s\u00A0]/g, '')))) {
      blk.lastChild.remove();
    }
    const hasHead = !!(blk.textContent.replace(/[\u200B\s\u00A0]/g, '') || blk.querySelector('img,.osmium-def-chip,.osmium-tag,.osmium-attn-badge'));

    const { box, iconSpan } = createAttentionBoxEl();
    const hasTail = !!(tailFrag.textContent.replace(/[\u200B\s\u00A0]/g, '') || tailFrag.querySelector('img,.osmium-def-chip,.osmium-tag,.osmium-attn-badge'));
    let firstMoved = null;
    if (hasTail) {
      firstMoved = tailFrag.firstChild;
      box.appendChild(tailFrag);
    }

    if (hasHead) blk.after(box);
    else blk.replaceWith(box);

    if (!box.nextElementSibling) {
      const p = document.createElement('p');
      p.innerHTML = '<br>';
      box.after(p);
    }
    focusInsideAttentionBox(box, iconSpan, firstMoved);
  }

  function replaceRangeWithAttnBadge(textNode, start, end) {
    const full = textNode.textContent;
    const frag = document.createDocumentFragment();
    if (start > 0) frag.appendChild(document.createTextNode(full.slice(0, start)));
    const badge = document.createElement('span');
    badge.className = 'osmium-attn-badge';
    badge.contentEditable = 'false';
    badge.draggable = true;
    badge.title = 'Attention';
    badge.innerHTML = ATTN_ICON_SVG;
    frag.appendChild(badge);
    const after = document.createTextNode('\u00A0' + full.slice(end));
    frag.appendChild(after);
    textNode.parentNode.replaceChild(frag, textNode);
    const sel = window.getSelection();
    const r = document.createRange();
    r.setStart(after, 1);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  function insertFormulaBox() {
    focusWriteEditor();
    document.execCommand('insertHTML', false, '<div class="osmium-formula-box">E = mc<sup>2</sup></div><p><br></p>');
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
  }

  function insertTableOfContents() {
    const headings = [...writeEditor.querySelectorAll('h1, h2, h3')];
    const itemsHtml = headings.length
      ? headings.map((h, i) => `<div class="osmium-toc-item" data-hidx="${i}" style="padding-left:${h.tagName === 'H1' ? 0 : h.tagName === 'H2' ? 12 : 24}px">• ${escapeHtml(h.textContent)}</div>`).join('')
      : '<div class="osmium-toc-item">Ajoutez des titres (H1, H2, H3) pour générer le sommaire</div>';
    focusWriteEditor();
    document.execCommand('insertHTML', false, `<div class="osmium-toc" contenteditable="false"><div class="osmium-toc-title">Sommaire</div>${itemsHtml}</div><p><br></p>`);
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
  }

  const SLASH_COMMANDS = [
    { label: 'Titre déployable', hint: '▸ Toggle', kw: 'toggle depliable cacher accordeon', run: insertToggleBlock },
    { label: 'Étiquette Définition', hint: '🏷 Survol', kw: 'definition survol glossaire etiquette notion', run: insertDefinitionBlock },
    { label: 'Étiquette colorée', hint: '◈ Tag', kw: 'etiquette tag badge label pill', run: insertInlineTag },
    { label: 'Saut de page', hint: '📄 Page', kw: 'saut page break nouvelle', run: insertPageBreak },
    { label: 'Paysage divisé par 2', hint: '▥ ÷2', kw: 'paysage landscape divise deux moitie', run: () => setQuickOrient('landscape-split') },
    { label: '2 Colonnes', hint: '▥ Layout', kw: 'colonnes layout grid split', run: insertTwoColumns },
    { label: 'Sommaire auto', hint: 'TOC', kw: 'sommaire table matieres toc', run: insertTableOfContents },
    { label: 'Encadré Formule', hint: '∑ Math', kw: 'formule equation math science', run: insertFormulaBox },
    { label: 'Checklist interactive', hint: '☑ Tâche', kw: 'checklist todo tache', run: insertChecklistRow },
    { label: 'Attention (case 9pt)', hint: '⚠ Case', kw: 'attention warning alerte danger case encadre', run: insertAttentionCallout },
    { label: 'Icône Attention seule', hint: '⚠', kw: 'icone logo attention warning alerte', run: insertAttentionIcon },
    { label: 'Encadré Note', hint: '❝ Callout', kw: 'encadre note callout info', run: insertCalloutBlock },
    { label: 'Titre 1', hint: 'H1', kw: 'titre1 h1 heading', run: () => document.execCommand('formatBlock', false, '<H1>') },
    { label: 'Titre 2', hint: 'H2', kw: 'titre2 h2 heading', run: () => document.execCommand('formatBlock', false, '<H2>') },
    { label: 'Titre ASCII', hint: '███', kw: 'ascii art banner', run: () => openAsciiModal() },
    { label: 'Tableau', hint: '2×2', kw: 'tableau table', run: () => document.getElementById('btnWriteTable').click() },
    { label: 'Insérer une image', hint: '🖼', kw: 'image photo', run: () => triggerImagePicker('write') },
    { label: 'Bloc de code', hint: '</>', kw: 'code pre syntaxe programme', run: () => insertCodeBlock() },
    { label: 'Date du jour', hint: 'Aujourd’hui', kw: 'date jour', run: () => document.execCommand('insertText', false, new Date().toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })) },
    { label: 'Séparateur', hint: '---', kw: 'separateur ligne hr diviseur', run: () => insertHorizontalDivider() }
  ];

  function checkSlashTrigger() {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return;
    const range = sel.getRangeAt(0);
    const node = range.startContainer;
    if (node.nodeType !== Node.TEXT_NODE) { slashMenu.classList.remove('open'); return; }
    if (node.parentElement?.closest('pre, code, .osmium-code-pre')) { slashMenu.classList.remove('open'); return; }
    const before = node.textContent.slice(0, range.startOffset);
    const match = before.match(/(?:^|\s)\/([a-zA-Z0-9éèêà]*)$/);
    if (match) {
      const q = match[1].toLowerCase();
      const filtered = SLASH_COMMANDS.filter(c => !q || c.label.toLowerCase().includes(q) || c.kw.includes(q));
      if (!filtered.length) { slashMenu.classList.remove('open'); return; }
      const rect = range.getBoundingClientRect();
      slashMenu.innerHTML = '';
      slashActiveIdx = 0;
      filtered.forEach((cmd, i) => {
        const btn = document.createElement('button');
        btn.className = 'slash-item tactile' + (i === 0 ? ' active' : '');
        btn.innerHTML = `<span>${escapeHtml(cmd.label)}</span><span class="slash-hint">${escapeHtml(cmd.hint)}</span>`;
        btn.addEventListener('click', () => {
          slashMenu.classList.remove('open');
          const delLen = match[1].length + 1;
          const r = document.createRange();
          r.setStart(node, Math.max(0, range.startOffset - delLen));
          r.setEnd(node, range.startOffset);
          r.deleteContents();
          cmd.run();
        });
        slashMenu.appendChild(btn);
      });
      slashMenu.style.left = Math.min(rect.left || 320, window.innerWidth - 260) + 'px';
      slashMenu.style.top = Math.min((rect.bottom || 220) + 6, window.innerHeight - 320) + 'px';
      slashMenu.classList.add('open');
    } else {
      slashMenu.classList.remove('open');
    }
  }

  writeEditor.addEventListener('input', (e) => {
    const sel = window.getSelection();
    const anchorEl = sel?.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
    const codePre = e.target.closest?.('.osmium-code-pre') || anchorEl?.closest?.('.osmium-code-pre');
    if (codePre) highlightCodeBlock(codePre);
    const inCalloutEl = e.target.closest?.('.osmium-callout') || anchorEl?.closest?.('.osmium-callout');
    if (inCalloutEl) normalizeCalloutContent(inCalloutEl);
    const smartConverted = handleSmartScripts(writeEditor, e.inputType || '');
    checkSlashTrigger();
    paginatePages();
    updateWriteMetrics();
    const isWordBoundary = !!smartConverted || e.inputType === 'insertParagraph' || e.inputType === 'insertFromPaste' ||
      (e.data && /[\s.,;!?\n]/.test(e.data));
    pushHistorySnapshot(!!isWordBoundary);
    const item = items.find(i => i.id === activeId);
    if (!item) return;
    item.content = getWriteHtml();
    item.updatedAt = Date.now();
    writeSavePill.textContent = 'Modifications...';
    scheduleSave(() => { writeSavePill.textContent = 'Enregistré'; });
  });

  function ensureEditableParagraphAfterHr(hr) {
    let next = hr.nextElementSibling;
    if (!next || !['P', 'DIV', 'H1', 'H2', 'H3'].includes(next.tagName) || next.className) {
      next = document.createElement('p');
      next.innerHTML = '<br>';
      hr.after(next);
    }
    placeCaretAtStart(next);
    return next;
  }

  function insertHorizontalDivider() {
    const sel = window.getSelection();
    const hadSel = !!(sel && sel.rangeCount && writeEditor.contains(sel.getRangeAt(0).startContainer));
    focusWriteEditor();
    if (!hadSel && lastWriteRange && writeEditor.contains(lastWriteRange.startContainer)) {
      const s = window.getSelection();
      s.removeAllRanges();
      s.addRange(lastWriteRange);
    }
    const curSel = window.getSelection();
    if (!curSel || !curSel.rangeCount || !writeEditor.contains(curSel.getRangeAt(0).startContainer)) return;
    const range = curSel.getRangeAt(0);
    const host = range.startContainer.nodeType === 1 ? range.startContainer : range.startContainer.parentElement;
    if (host?.closest('.osmium-code-pre, pre, code')) return;
    const blk = getTopBlockInPage(range.startContainer);
    if (!blk) {
      document.execCommand('insertHorizontalRule', false, null);
      paginatePages();
      pushHistorySnapshot(true);
      writeEditor.dispatchEvent(new Event('input'));
      playSound('script');
      return;
    }
    const hr = document.createElement('hr');
    if (isBlankEditorBlock(blk)) {
      blk.replaceWith(hr);
    } else if (['P', 'DIV', 'H1', 'H2', 'H3'].includes(blk.tagName) && !blk.className) {
      const tailRange = document.createRange();
      tailRange.setStart(range.startContainer, range.startOffset);
      tailRange.setEnd(blk, blk.childNodes.length);
      const tailFrag = tailRange.extractContents();
      const tailTmp = document.createElement('p');
      tailTmp.appendChild(tailFrag);
      const hasTail = !!(tailTmp.textContent.replace(/\u200B/g, '').trim() || tailTmp.querySelector('img,.osmium-def-chip,.osmium-tag,.osmium-attn-badge'));
      const blkHasHead = !!(blk.textContent.replace(/\u200B/g, '').trim() || blk.querySelector('img,.osmium-def-chip,.osmium-tag,.osmium-attn-badge'));
      if (!blkHasHead) {
        blk.replaceWith(hr);
      } else {
        blk.after(hr);
      }
      if (hasTail) hr.after(tailTmp);
    } else {
      blk.after(hr);
    }
    ensureEditableParagraphAfterHr(hr);
    paginatePages();
    updateWriteMetrics();
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
    playSound('script');
  }

  function convertTripleDashToHr(textNode, caretOffset) {
    if (!textNode || textNode.nodeType !== Node.TEXT_NODE || !writeEditor.contains(textNode)) return false;
    const host = textNode.parentElement;
    if (!host || host.closest('sub, sup, pre, code, .osmium-code-pre, .osmium-ascii, .osmium-attn-badge, .osmium-def-chip, .osmium-tag, .osmium-formula-box, .osmium-callout, .osmium-check-row, td, th, li')) return false;
    const before = textNode.textContent.slice(0, caretOffset);
    const after = textNode.textContent.slice(caretOffset);
    if (!/^[\s\u00A0\u200B]*---[\s\u00A0]*$/.test(before)) return false;
    if (after.replace(/[\s\u00A0\u200B]/g, '').length > 0) return false;

    const blk = getTopBlockInPage(textNode);
    if (!blk || !['P', 'DIV', 'H1', 'H2', 'H3'].includes(blk.tagName) || blk.className) return false;

    const hasMediaOrChip = !!blk.querySelector('img,table,hr,pre,details,.osmium-def-chip,.osmium-tag,.osmium-attn-badge');
    const wholeBlkNorm = blk.textContent.replace(/[\s\u00A0\u200B]/g, '');
    if (wholeBlkNorm === '---' && !hasMediaOrChip) {
      pushHistorySnapshot(true);
      const hr = document.createElement('hr');
      blk.replaceWith(hr);
      ensureEditableParagraphAfterHr(hr);
      return true;
    }

    if (textNode.parentElement === blk) {
      let prev = textNode.previousSibling;
      while (prev && prev.nodeType === Node.TEXT_NODE && !prev.nodeValue.replace(/[\s\u00A0\u200B]/g, '')) {
        prev = prev.previousSibling;
      }
      if (prev && prev.nodeName === 'BR') {
        pushHistorySnapshot(true);
        const tailNodes = [];
        let cur = textNode.nextSibling;
        while (cur) {
          const nxt = cur.nextSibling;
          tailNodes.push(cur);
          cur.remove();
          cur = nxt;
        }
        while (textNode.previousSibling && textNode.previousSibling !== prev) {
          textNode.previousSibling.remove();
        }
        prev.remove();
        textNode.remove();
        while (tailNodes.length && tailNodes[0].nodeName === 'BR') tailNodes.shift();

        const hr = document.createElement('hr');
        blk.after(hr);
        const tailP = document.createElement('p');
        tailNodes.forEach(n => tailP.appendChild(n));
        const hasTail = !!(tailP.textContent.replace(/[\s\u00A0\u200B]/g, '').trim() || tailP.querySelector('img,.osmium-def-chip,.osmium-tag,.osmium-attn-badge'));
        if (hasTail) {
          hr.after(tailP);
          placeCaretAtStart(tailP);
        } else {
          ensureEditableParagraphAfterHr(hr);
        }
        return true;
      }
    }
    return false;
  }

  function handleSmartScripts(targetEl, inputType = '') {
    if (inputType && inputType.startsWith('delete')) return false;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    const node = range.startContainer;
    if (node.nodeType !== Node.TEXT_NODE || !targetEl.contains(node)) return false;
    if (node.parentElement && node.parentElement.closest('sub, sup, pre, code, .osmium-code-pre, .osmium-attn-badge, .osmium-callout')) return false;

    if (convertTripleDashToHr(node, range.startOffset)) {
      playSound('script');
      return true;
    }
    const beforeAttn = node.textContent.slice(0, range.startOffset);
    const attnColon = beforeAttn.match(/(?:^|[\s\u00A0])(attention)\s*(:)$/i);
    if (attnColon) {
      pushHistorySnapshot(true);
      replaceRangeWithAttnBox(node, beforeAttn.toLowerCase().lastIndexOf('attention'), range.startOffset);
      playSound('script');
      return true;
    }
    const inBlk = getTopBlockInPage(node);
    let atLineStart = !node.previousSibling || node.previousSibling.nodeName === 'BR';
    if (!atLineStart && inBlk && inBlk.contains(node)) {
      const lr = document.createRange();
      lr.setStart(inBlk, 0);
      lr.setEnd(node, 0);
      if (!lr.toString().replace(/[\s\u00A0\u200B\n]/g, '') && !lr.cloneContents().querySelector('img,.osmium-def-chip,.osmium-tag,.osmium-attn-badge')) {
        atLineStart = true;
      }
    }
    if (atLineStart && /^[\s\u00A0\u200B]*(attention)[\s\u00A0]$/i.test(beforeAttn)) {
      pushHistorySnapshot(true);
      replaceRangeWithAttnBox(node, 0, range.startOffset);
      playSound('script');
      return true;
    }

    if (!autoScriptEnabled) return false;

    const before = node.textContent.slice(0, range.startOffset);
    const braced = before.match(/([_^])\{([^}]+)\}$/);
    if (braced) {
      pushHistorySnapshot(true);
      replaceScript(node, range.startOffset - braced[0].length, range.startOffset, braced[1] === '_' ? 'sub' : 'sup', braced[2], '');
      playSound('script');
      return true;
    }
    const chem = before.match(/([_^])(\d+)([A-Za-z])$/);
    if (chem) {
      pushHistorySnapshot(true);
      replaceScript(node, range.startOffset - chem[0].length, range.startOffset, chem[1] === '_' ? 'sub' : 'sup', chem[2], chem[3]);
      playSound('script');
      return true;
    }
    const simple = before.match(/([_^])([A-Za-z0-9+\-]+)([\s.,;!?)])$/);
    if (simple) {
      pushHistorySnapshot(true);
      replaceScript(node, range.startOffset - simple[0].length, range.startOffset, simple[1] === '_' ? 'sub' : 'sup', simple[2], simple[3]);
      playSound('script');
      return true;
    }
    return false;
  }

  function replaceScript(textNode, start, end, tag, inner, trailing) {
    const full = textNode.textContent;
    const frag = document.createDocumentFragment();
    if (start > 0) frag.appendChild(document.createTextNode(full.slice(0, start)));
    const el = document.createElement(tag);
    el.textContent = inner;
    frag.appendChild(el);
    const after = document.createTextNode((trailing || '\u200B') + full.slice(end));
    frag.appendChild(after);
    textNode.parentNode.replaceChild(frag, textNode);
    const sel = window.getSelection();
    const r = document.createRange();
    r.setStart(after, trailing ? trailing.length : 1);
    r.collapse(true);
    sel.removeAllRanges();
    sel.addRange(r);
  }

  let lastOutlineSig = '';
  let outlineRefreshTimer = null;
  let outlineHeadingEls = [];

  function syncWriteOutlineUi() {
    const panel = document.getElementById('writeOutlinePanel');
    const btn = document.getElementById('btnWriteOutline');
    if (panel) panel.classList.toggle('open', writeOutlineOpen);
    if (btn) btn.classList.toggle('on', writeOutlineOpen);
  }

  function syncTypewriterUi() {
    document.body.classList.toggle('write-focus-mode', writeTypewriterFocus);
    document.getElementById('btnWriteTypewriter')?.classList.toggle('on', writeTypewriterFocus);
  }

  function updateTypewriterFocus() {
    writeEditor.querySelectorAll('.focus-active-block').forEach(el => el.classList.remove('focus-active-block'));
    if (!writeTypewriterFocus) return;
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    let node = sel.anchorNode;
    if (!node) return;
    if (node.nodeType !== 1) node = node.parentElement;
    const page = node?.closest?.('.osmium-page-inner');
    if (!page || !writeEditor.contains(page)) return;
    let block = node;
    while (block && block.parentElement !== page) block = block.parentElement;
    if (block && block.parentElement === page) block.classList.add('focus-active-block');
  }

  function renderWriteOutline() {
    const list = document.getElementById('writeOutlineList');
    if (!list) return;
    const headings = [...writeEditor.querySelectorAll('h1, h2, h3')];
    const sheets = getSheets();
    const sig = headings.map(h => `${h.tagName}:${(h.textContent || '').trim()}`).join('|') + `@${sheets.length}`;
    if (sig === lastOutlineSig && list.children.length) {
      syncActiveOutlineItem();
      return;
    }
    lastOutlineSig = sig;
    outlineHeadingEls = headings;
    list.innerHTML = '';

    if (!headings.length) {
      const em = document.createElement('div');
      em.className = 'write-outline-empty';
      em.innerHTML = '<div>Aucun titre (H1, H2, H3) détecté.</div><button class="pill-btn tactile" id="btnOutlineAddH1" style="margin-top:8px;justify-content:center">+ Ajouter un Titre 1</button>';
      list.appendChild(em);
      em.querySelector('#btnOutlineAddH1')?.addEventListener('click', () => {
        focusWriteEditor();
        document.execCommand('formatBlock', false, '<H1>');
        updateWriteToolbarState();
        renderWriteOutline();
      });
      return;
    }

    headings.forEach((h, idx) => {
      const text = (h.textContent || '').trim() || `Section ${idx + 1}`;
      const lvl = h.tagName === 'H1' ? 1 : h.tagName === 'H2' ? 2 : 3;
      const sh = getSheetOfPage(h.closest('.osmium-page-inner'));
      const pageNum = Math.max(1, sheets.indexOf(sh) + 1);
      const btn = document.createElement('button');
      btn.className = `outline-item outline-lvl-${lvl} tactile`;
      btn.dataset.hidx = String(idx);
      btn.innerHTML = `<span class="outline-item-dot"></span><span class="outline-item-text">${escapeHtml(text)}</span><span class="outline-item-page">p.${pageNum}</span>`;
      btn.addEventListener('click', () => {
        h.scrollIntoView({ behavior: 'smooth', block: 'center' });
        h.classList.remove('outline-target-flash');
        void h.offsetWidth;
        h.classList.add('outline-target-flash');
        setTimeout(() => h.classList.remove('outline-target-flash'), 1200);
        try {
          const r = document.createRange();
          r.selectNodeContents(h);
          r.collapse(false);
          const sel = window.getSelection();
          sel.removeAllRanges();
          sel.addRange(r);
          updateTypewriterFocus();
        } catch {}
        list.querySelectorAll('.outline-item').forEach(o => o.classList.remove('active'));
        btn.classList.add('active');
        playSound('tap');
      });
      list.appendChild(btn);
    });
    syncActiveOutlineItem();
  }

  function syncActiveOutlineItem() {
    const list = document.getElementById('writeOutlineList');
    if (!list || !outlineHeadingEls.length || !writeOutlineOpen) return;
    const vpTop = writeViewport.getBoundingClientRect().top + 110;
    let activeIdx = 0;
    outlineHeadingEls.forEach((h, idx) => {
      if (!h.isConnected) return;
      if (h.getBoundingClientRect().top <= vpTop) activeIdx = idx;
    });
    list.querySelectorAll('.outline-item').forEach((el, idx) => el.classList.toggle('active', idx === activeIdx));
  }

  function scheduleOutlineRefresh() {
    clearTimeout(outlineRefreshTimer);
    outlineRefreshTimer = setTimeout(() => {
      if (writeOutlineOpen) renderWriteOutline();
    }, 150);
  }

  function updateWriteGoalUi(words) {
    const lbl = document.getElementById('wordGoalText');
    const fill = document.getElementById('writeGoalFill');
    const card = document.getElementById('writeGoalCard');
    if (lbl) lbl.textContent = `${words} / ${writeWordGoal} mots`;
    const pct = Math.min(100, Math.round((words / Math.max(1, writeWordGoal)) * 100));
    if (fill) fill.style.width = `${pct}%`;
    if (card) card.classList.toggle('achieved', words >= writeWordGoal);
  }

  let lastTotalWords = 0;
  let lastTotalChars = 0;

  function syncWriteCountersDisplay() {
    const wcEl = document.getElementById('wordCount');
    const ccEl = document.getElementById('charCount');
    if (!wcEl || !ccEl) return;
    let selTxt = '';
    try {
      const sel = window.getSelection();
      if (sel && !sel.isCollapsed && sel.anchorNode && writeEditor.contains(sel.anchorNode)) {
        selTxt = sel.toString().trim();
      }
    } catch {}
    if (selTxt) {
      const selWords = selTxt.split(/\s+/).length;
      const selChars = selTxt.replace(/\s+/g, '').length;
      wcEl.textContent = `${selWords} / ${lastTotalWords}`;
      ccEl.textContent = `${selChars} / ${lastTotalChars}`;
    } else {
      wcEl.textContent = lastTotalWords;
      ccEl.textContent = lastTotalChars;
    }
  }

  function updateWriteMetrics() {
    const txt = getPages().map(p => p.innerText || '').join(' ').trim();
    const words = txt ? txt.split(/\s+/).length : 0;
    const chars = txt.replace(/\s+/g, '').length;
    lastTotalWords = words;
    lastTotalChars = chars;
    syncWriteCountersDisplay();
    document.getElementById('readTime').textContent = words === 0 ? '0 min' : `${Math.max(1, Math.ceil(words / 220))} min`;
    updateWriteGoalUi(words);
    scheduleOutlineRefresh();
  }

  function updateWriteToolbarState() {
    document.querySelectorAll('#view-write .tb-btn[data-cmd]').forEach(b => {
      const cmd = b.dataset.cmd;
      if (cmd === 'undo' || cmd === 'redo' || cmd === 'removeFormat') return;
      try { b.classList.toggle('active', document.queryCommandState(cmd)); } catch {}
    });
    try {
      const sel = window.getSelection();
      const anchorEl = sel?.anchorNode ? (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement) : null;
      const codePre = anchorEl?.closest?.('.osmium-code-pre');
      const warnCallout = anchorEl?.closest?.('.osmium-callout.callout-warn');
      const fsSel = document.getElementById('fontSizeSelect');
      if (codePre && fsSel) {
        const curSize = codePre.closest('.osmium-code-wrap')?.dataset?.size || codePre.style.fontSize || '9pt';
        if ([...fsSel.options].some(o => o.value === curSize)) fsSel.value = curSize;
      } else if (warnCallout && fsSel) {
        const sizedAncestor = anchorEl?.closest?.('[style*="font-size"], font[size]');
        if (!sizedAncestor || !warnCallout.contains(sizedAncestor)) {
          if ([...fsSel.options].some(o => o.value === '9pt')) fsSel.value = '9pt';
        }
      }
      const blk = (document.queryCommandValue('formatBlock') || 'p').toUpperCase().replace(/[<>]/g, '');
      const selBlk = document.getElementById('blockSelect');
      if (selBlk && [...selBlk.options].some(o => o.value === blk)) selBlk.value = blk;
    } catch {}
  }

  writeEditor.addEventListener('keyup', () => { updateWriteToolbarState(); updateTypewriterFocus(); syncWriteCountersDisplay(); });
  writeEditor.addEventListener('mouseup', () => { updateWriteToolbarState(); updateTypewriterFocus(); syncWriteCountersDisplay(); });

  document.getElementById('btnWriteOutline')?.addEventListener('click', () => {
    writeOutlineOpen = !writeOutlineOpen;
    localStorage.setItem(OUTLINE_KEY, writeOutlineOpen ? 'on' : 'off');
    syncWriteOutlineUi();
    if (writeOutlineOpen) {
      lastOutlineSig = '';
      renderWriteOutline();
    }
    playSound('switch');
  });

  document.getElementById('btnOutlineInsertToc')?.addEventListener('click', () => {
    insertTableOfContents();
    playSound('script');
    showToast('Sommaire cliquable inséré');
  });

  document.getElementById('btnWriteTypewriter')?.addEventListener('click', () => {
    writeTypewriterFocus = !writeTypewriterFocus;
    localStorage.setItem(TYPEWRITER_KEY, writeTypewriterFocus ? 'on' : 'off');
    syncTypewriterUi();
    updateTypewriterFocus();
    playSound('switch');
    showToast(writeTypewriterFocus ? 'Mode Focus activé (paragraphe actif net)' : 'Mode Focus désactivé');
  });

  document.getElementById('btnEditWordGoal')?.addEventListener('click', () => {
    const card = document.getElementById('writeGoalCard');
    if (!card || card.querySelector('.write-goal-inline-input')) return;
    const btn = document.getElementById('btnEditWordGoal');
    const inp = document.createElement('input');
    inp.type = 'number';
    inp.min = '50';
    inp.max = '100000';
    inp.step = '50';
    inp.value = String(writeWordGoal);
    inp.className = 'write-goal-inline-input';
    btn.replaceWith(inp);
    inp.focus();
    inp.select();
    const finish = (apply) => {
      if (apply) {
        const val = parseInt(inp.value, 10);
        if (!isNaN(val) && val >= 50) {
          writeWordGoal = Math.min(100000, val);
          localStorage.setItem(WORD_GOAL_KEY, String(writeWordGoal));
        }
      }
      inp.replaceWith(btn);
      updateWriteMetrics();
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    inp.addEventListener('blur', () => finish(true), { once: true });
  });

  document.querySelectorAll('#view-write .tb-btn[data-cmd]').forEach(b => {
    b.addEventListener('click', () => {
      const cmd = b.dataset.cmd;
      if (cmd === 'undo') { performUndo(); return; }
      if (cmd === 'redo') { performRedo(); return; }
      focusWriteEditor();
      document.execCommand(cmd, false, null);
      updateWriteToolbarState();
      pushHistorySnapshot(true);
    });
  });
  document.getElementById('blockSelect').addEventListener('change', (e) => {
    focusWriteEditor();
    if (e.target.value === 'PRE') {
      insertCodeBlock();
      return;
    }
    document.execCommand('formatBlock', false, `<${e.target.value}>`);
  });
  document.getElementById('btnWriteChecklist').addEventListener('click', insertChecklistRow);
  document.getElementById('btnWriteToggle').addEventListener('click', insertToggleBlock);
  document.getElementById('btnWriteDef').addEventListener('click', insertDefinitionBlock);
  document.getElementById('btnWriteTag').addEventListener('click', insertInlineTag);
  document.getElementById('btnWriteCols').addEventListener('click', insertTwoColumns);
  document.getElementById('btnWriteCallout').addEventListener('click', insertCalloutBlock);
  document.getElementById('btnWriteCode')?.addEventListener('click', () => insertCodeBlock());
  document.getElementById('btnWriteImage').addEventListener('click', () => triggerImagePicker('write'));
  document.getElementById('btnWriteHr').addEventListener('click', () => insertHorizontalDivider());
  document.getElementById('btnWriteTable').addEventListener('click', () => {
    insertPremiumTable(2, 2);
  });

  const writeZoomEl = document.getElementById('writeZoom');
  const zoomLabelEl = document.getElementById('zoomLabel');
  writeZoomEl.addEventListener('input', (e) => {
    const z = e.target.value;
    zoomLabelEl.textContent = `${z}%`;
    writeEditor.style.transform = `scale(${z / 100})`;
  });
  if (zoomLabelEl) {
    zoomLabelEl.style.cursor = 'pointer';
    zoomLabelEl.title = 'Cliquer pour réinitialiser le zoom à 100 %';
    zoomLabelEl.addEventListener('click', () => {
      writeZoomEl.value = '100';
      zoomLabelEl.textContent = '100%';
      writeEditor.style.transform = 'scale(1)';
      playSound('tap');
    });
  }

  document.getElementById('btnWriteTheme').addEventListener('click', () => {
    setPaperTheme(!paperLightEnabled);
    showToast(paperLightEnabled ? 'Pages blanches activées' : 'Papier sombre activé');
  });
  document.getElementById('btnToggleFocus').addEventListener('click', () => {
    document.getElementById('sidebar').classList.toggle('collapsed');
  });

  function htmlToMarkdown(root) {
    const defsMap = new Map();
    const walk = (node) => {
      if (!node) return '';
      if (node.nodeType === 3) return node.textContent;
      if (node.nodeType !== 1) return '';
      const cl = node.classList;
      if (cl?.contains('osmium-split-divider')) return '\n\n---\n\n';
      if (cl?.contains('osmium-toc')) return '';
      if (cl?.contains('osmium-code-wrap')) {
        const lang = node.dataset?.lang && node.dataset.lang !== 'auto' ? node.dataset.lang : '';
        const pre = node.querySelector('.osmium-code-pre');
        return `\n\`\`\`${lang}\n${extractCodeText(pre).replace(/\n$/, '')}\n\`\`\`\n\n`;
      }
      if (cl?.contains('osmium-code-head')) return '';
      if (cl?.contains('osmium-def-chip')) {
        const term = (node.textContent || '').trim();
        const def = (node.getAttribute('data-def') || '').replace(/\r\n/g, '\n').trim();
        if (term && def && !defsMap.has(term)) defsMap.set(term, def);
        return term ? `**${term}**` : '';
      }
      if (cl?.contains('osmium-tag')) {
        const t = (node.textContent || '').trim();
        return t ? `\`[${t}]\`` : '';
      }
      if (cl?.contains('osmium-attn-badge')) return '[Attention] ';
      if (cl?.contains('osmium-callout-title')) return '';
      if (cl?.contains('osmium-callout')) {
        const isWarn = cl.contains('callout-warn');
        const body = [...node.childNodes].map(walk).join('').trim();
        const lines = body.split(/\r?\n/).map(l => `> ${l}`).join('\n');
        return `\n> [!${isWarn ? 'WARNING' : 'NOTE'}]\n${lines}\n\n`;
      }
      if (cl?.contains('osmium-check-row')) {
        const done = cl.contains('done');
        const txtEl = node.querySelector('.osmium-check-text');
        const txt = txtEl ? [...txtEl.childNodes].map(walk).join('').trim() : (node.textContent || '').trim();
        return `- [${done ? 'x' : ' '}] ${txt}\n`;
      }
      if (cl?.contains('osmium-toggle')) {
        const sumEl = node.querySelector('summary');
        const bodyEl = node.querySelector('.osmium-toggle-body');
        const sumTxt = sumEl ? (sumEl.textContent || '').trim() : 'Section';
        const bodyTxt = bodyEl ? [...bodyEl.childNodes].map(walk).join('').trim() : '';
        return `\n#### ▸ ${sumTxt}\n${bodyTxt}\n\n`;
      }

      const tag = node.tagName;
      if (tag === 'IMG') {
        const alt = (node.getAttribute('alt') || '').trim();
        return `\n[Image : ${alt || 'Illustration intégrée'}]\n`;
      }
      if (tag === 'BR') return '\n';
      if (tag === 'PRE') {
        if (cl?.contains('osmium-ascii')) return `\n\`\`\`text\n${(node.textContent || '').replace(/\n$/, '')}\n\`\`\`\n\n`;
        return `\n\`\`\`\n${extractCodeText(node).replace(/\n$/, '')}\n\`\`\`\n\n`;
      }
      if (tag === 'TABLE') {
        const rows = [...node.querySelectorAll('tr')].map(tr => {
          const cells = [];
          [...tr.children].filter(c => c.tagName === 'TD' || c.tagName === 'TH').forEach(c => {
            const rawTxt = ([...c.childNodes].map(walk).join('') || c.textContent || '')
              .replace(/\r?\n+/g, ' / ')
              .replace(/\s+/g, ' ')
              .replace(/\|/g, '\\|')
              .trim();
            const span = Math.max(1, parseInt(c.getAttribute('colspan') || '1', 10) || 1);
            cells.push(rawTxt);
            for (let s = 1; s < span; s++) cells.push('→');
          });
          return cells;
        }).filter(r => r.length > 0);
        if (!rows.length) return '';
        const colCount = Math.max(...rows.map(r => r.length));
        const padRow = (r) => '| ' + Array.from({ length: colCount }, (_, i) => r[i] ?? '').join(' | ') + ' |';
        const sep = '| ' + Array.from({ length: colCount }, () => '---').join(' | ') + ' |';
        return '\n' + [padRow(rows[0]), sep, ...rows.slice(1).map(padRow)].join('\n') + '\n\n';
      }

      const inner = [...node.childNodes].map(walk).join('');
      if (tag === 'H1') return `\n# ${inner.trim()}\n\n`;
      if (tag === 'H2') return `\n## ${inner.trim()}\n\n`;
      if (tag === 'H3') return `\n### ${inner.trim()}\n\n`;
      if (tag === 'P') return `${inner.trim()}\n\n`;
      if (tag === 'DIV' && !node.className) return `${inner.trim()}\n`;
      if (tag === 'STRONG' || tag === 'B') return inner.trim() ? `**${inner}**` : '';
      if (tag === 'EM' || tag === 'I') return inner.trim() ? `*${inner}*` : '';
      if (tag === 'CODE') return `\`${inner}\``;
      if (tag === 'SUB') return `_{${inner}}`;
      if (tag === 'SUP') return `^{${inner}}`;
      if (tag === 'A') {
        const href = node.getAttribute('href') || '';
        return href ? `[${inner}](${href})` : inner;
      }
      if (tag === 'LI') return `- ${inner.trim()}\n`;
      if (tag === 'UL' || tag === 'OL') return `\n${inner}\n`;
      if (tag === 'BLOCKQUOTE') return `\n> ${inner.trim().replace(/\n/g, '\n> ')}\n\n`;
      if (tag === 'HR') return `\n---\n\n`;
      return inner;
    };

    let md = walk(root)
      .replace(/\u00A0/g, ' ')
      .replace(/\u200B/g, '')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();

    if (defsMap.size > 0) {
      const glossLines = ['### Glossaire & Définitions intégrées'];
      defsMap.forEach((def, term) => {
        const cleanDef = def.split('\n').map(l => l.trim()).filter(Boolean).join(' — ');
        glossLines.push(`- **${term}** : ${cleanDef}`);
      });
      md += `\n\n${glossLines.join('\n')}`;
    }
    return md;
  }

  // --- Structured AI / LLM Context Serializer (Write, Calc, Slide, Draw, Folders & Workspace) ---
  function serializeWriteHtmlForAi(htmlStr) {
    const tmp = document.createElement('div');
    tmp.innerHTML = htmlStr || '';
    return htmlToMarkdown(tmp);
  }

  function serializeSlideForAi(item) {
    const slides = Array.isArray(item.slides) ? item.slides : [];
    if (!slides.length) return '*(Aucune diapositive)*';
    return slides.map((s, idx) => {
      const parts = [`### Diapositive ${idx + 1} : ${(s.title || 'Sans titre').trim()}`];
      if (s.body && String(s.body).trim()) parts.push(String(s.body).trim());
      if (s.image) parts.push('[Image / Illustration sur cette diapositive]');
      return parts.join('\n');
    }).join('\n\n');
  }

  function serializeDrawForAi(item) {
    const els = Array.isArray(item.elements) ? item.elements : [];
    if (!els.length) return '*(Toile Draw vide)*';
    const shapes = [];
    const arrows = [];
    let freehandCount = 0;

    els.forEach((el, idx) => {
      if (!el || !el.type) return;
      if (el.type === 'pen' || el.type === 'marker') { freehandCount++; return; }
      if (el.type === 'arrow' || el.type === 'line') {
        arrows.push(el);
        return;
      }
      const x = Number(el.x) || 0, y = Number(el.y) || 0;
      const w = Number(el.w) || 120, h = Number(el.h) || 60;
      const txt = String(el.text || '').replace(/\s+/g, ' ').trim();
      shapes.push({
        idx: idx + 1,
        id: `N${shapes.length + 1}`,
        type: el.type,
        label: txt,
        cx: x + w / 2,
        cy: y + h / 2,
        x0: Math.min(x, x + w),
        x1: Math.max(x, x + w),
        y0: Math.min(y, y + h),
        y1: Math.max(y, y + h)
      });
    });

    const nearestShape = (px, py) => {
      let best = null, bestD = 90;
      shapes.forEach(s => {
        const dx = px < s.x0 ? s.x0 - px : (px > s.x1 ? px - s.x1 : 0);
        const dy = py < s.y0 ? s.y0 - py : (py > s.y1 ? py - s.y1 : 0);
        const d = Math.hypot(dx, dy);
        if (d < bestD) { bestD = d; best = s; }
      });
      return best;
    };

    const links = [];
    arrows.forEach(a => {
      const sx = Number(a.x) || 0, sy = Number(a.y) || 0;
      const ex = sx + (Number(a.w) || 0), ey = sy + (Number(a.h) || 0);
      const from = nearestShape(sx, sy);
      const to = nearestShape(ex, ey);
      const arrowLbl = String(a.text || '').trim();
      if (from && to && from !== to) {
        links.push({ from, to, dir: a.type === 'arrow', label: arrowLbl });
      }
    });

    const out = [];
    const labeled = shapes.filter(s => s.label);
    if (labeled.length) {
      out.push('**Éléments & Textes du schéma :**');
      labeled.forEach(s => {
        const kind = s.type === 'sticky' ? 'Note' : s.type === 'diamond' ? 'Décision' : s.type === 'text' ? 'Texte' : 'Bloc';
        out.push(`- [${s.id} · ${kind}] ${s.label}`);
      });
    }
    if (links.length) {
      out.push('\n**Connexions détectées (Mermaid) :**');
      const mLines = ['```mermaid', 'flowchart LR'];
      links.forEach(l => {
        const fTxt = (l.from.label || l.from.type).replace(/"/g, "'");
        const tTxt = (l.to.label || l.to.type).replace(/"/g, "'");
        const op = l.dir ? (l.label ? `-->|"${l.label.replace(/"/g, "'")}"|` : '-->') : '---';
        mLines.push(`  ${l.from.id}["${fTxt}"] ${op} ${l.to.id}["${tTxt}"]`);
      });
      mLines.push('```');
      out.push(mLines.join('\n'));
    }
    const metaCounts = [];
    const unlabeledCount = shapes.length - labeled.length;
    if (unlabeledCount > 0) metaCounts.push(`${unlabeledCount} forme(s) géométrique(s) sans texte`);
    if (freehandCount > 0) metaCounts.push(`${freehandCount} tracé(s) à main levée`);
    if (metaCounts.length) out.push(`\n*(Éléments visuels additionnels : ${metaCounts.join(', ')})*`);

    return out.join('\n').trim() || '*(Schéma graphique sans texte)*';
  }

  function serializeItemForAi(item) {
    if (!item) return '';
    if (item.type === 'write') {
      const isLiveWrite = item.id === activeId && document.getElementById('view-write')?.classList.contains('active');
      if (isLiveWrite) return htmlToMarkdown(writeEditor) || '*(Document vide)*';
      return serializeWriteHtmlForAi(item.content || '') || '*(Document vide)*';
    }
    if (item.type === 'sheet') {
      return window.OsmiumSheet?.toAiMarkdown?.(item) || '*(Feuille vide)*';
    }
    if (item.type === 'slide') {
      return serializeSlideForAi(item);
    }
    if (item.type === 'draw') {
      return serializeDrawForAi(item);
    }
    return '';
  }

  function buildAiContextBundle(opts = {}) {
    const scope = opts.scope || 'all';
    const format = opts.format || 'xml-md';
    const folderMap = new Map(folders.map(f => [f.id, f]));
    let targetItems = [];
    let bundleTitle = 'Espace Osmium';

    if (scope === 'current') {
      const docId = opts.targetDocId || activeId || items[0]?.id;
      const found = items.find(i => i.id === docId);
      if (found) {
        targetItems = [found];
        bundleTitle = found.title || 'Document Osmium';
      }
    } else if (scope === 'folder') {
      const fid = opts.targetFolderId || activeFolderId || folders[0]?.id;
      const fld = fid ? folderMap.get(fid) : null;
      if (fld) {
        targetItems = items.filter(i => i.folderId === fld.id);
        bundleTitle = `Dossier — ${fld.name}`;
      }
    } else if (scope === 'pinned') {
      targetItems = items.filter(i => i.pinned);
      bundleTitle = 'Favoris Osmium';
    } else {
      targetItems = [...items];
      bundleTitle = 'Tout l’espace Osmium';
    }

    targetItems = [...targetItems].sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

    if (!targetItems.length) {
      return { text: `*(Aucun document trouvé pour le périmètre « ${bundleTitle} »)*`, words: 0, tokens: 0, count: 0, title: bundleTitle };
    }

    const renderedDocs = targetItems.map((it, idx) => {
      const fldName = it.folderId ? (folderMap.get(it.folderId)?.name || '') : '';
      const body = serializeItemForAi(it);
      return {
        index: idx + 1,
        type: (it.type || 'write').toUpperCase(),
        title: it.title || 'Sans titre',
        folder: fldName,
        pinned: !!it.pinned,
        body
      };
    });

    let fullText = '';
    if (format === 'xml-md') {
      const lines = [
        `<osmium_context title="${bundleTitle.replace(/"/g, "'")}" documents="${renderedDocs.length}">`
      ];
      if (renderedDocs.length > 1) {
        lines.push('  <index>');
        renderedDocs.forEach(d => {
          lines.push(`    - [${d.index}] (${d.type}${d.folder ? ` · ${d.folder}` : ''}) ${d.title}`);
        });
        lines.push('  </index>');
      }
      renderedDocs.forEach(d => {
        const folderAttr = d.folder ? ` folder="${d.folder.replace(/"/g, "'")}"` : '';
        lines.push(`\n<document index="${d.index}" type="${d.type}" title="${d.title.replace(/"/g, "'")}"${folderAttr}>`);
        lines.push(d.body);
        lines.push('</document>');
      });
      lines.push('\n</osmium_context>');
      fullText = lines.join('\n');
    } else {
      const lines = [
        `# ${bundleTitle}`,
        `> Export structuré Osmium · ${renderedDocs.length} document${renderedDocs.length > 1 ? 's' : ''}`
      ];
      if (renderedDocs.length > 1) {
        lines.push('\n## Sommaire');
        renderedDocs.forEach(d => {
          lines.push(`${d.index}. **[${d.type}] ${d.title}**${d.folder ? ` *(Dossier : ${d.folder})*` : ''}`);
        });
      }
      renderedDocs.forEach(d => {
        lines.push(`\n---\n\n## [${d.type}] ${d.title}${d.folder ? ` *(Dossier : ${d.folder})*` : ''}\n`);
        lines.push(d.body);
      });
      fullText = lines.join('\n');
    }

    const trimmed = fullText.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const tokens = trimmed ? Math.max(1, Math.round(trimmed.length / 3.8)) : 0;
    return { text: trimmed, words, tokens, count: renderedDocs.length, title: bundleTitle };
  }

  window.OsmiumAiExport = {
    serializeWriteHtmlForAi,
    serializeSlideForAi,
    serializeDrawForAi,
    serializeItemForAi,
    buildAiContextBundle
  };

  // --- AI Export Modal & Quick Copy Wiring ---
  const aiExportModal = document.getElementById('aiExportModal');
  const aiScopeSelect = document.getElementById('aiScopeSelect');
  const aiFormatSelect = document.getElementById('aiFormatSelect');
  const aiExportPreview = document.getElementById('aiExportPreview');
  const aiExportStatsPill = document.getElementById('aiExportStatsPill');
  let aiModalTargetDocId = null;
  let aiModalTargetFolderId = null;
  let lastAiBundle = null;

  function refreshAiExportModalPreview() {
    if (!aiScopeSelect || !aiFormatSelect || !aiExportPreview) return;
    lastAiBundle = buildAiContextBundle({
      scope: aiScopeSelect.value,
      format: aiFormatSelect.value,
      targetDocId: aiModalTargetDocId,
      targetFolderId: aiModalTargetFolderId
    });
    aiExportPreview.value = lastAiBundle.text;
    if (aiExportStatsPill) {
      aiExportStatsPill.textContent = `${lastAiBundle.count} doc${lastAiBundle.count > 1 ? 's' : ''} · ${lastAiBundle.words} mots · ~${lastAiBundle.tokens} tokens`;
    }
  }

  function openAiExportModal(opts = {}) {
    if (!aiExportModal) return;
    aiModalTargetDocId = opts.targetDocId || activeId || items[0]?.id || null;
    aiModalTargetFolderId = opts.targetFolderId || activeFolderId || folders[0]?.id || null;

    if (aiScopeSelect) {
      const curOpt = aiScopeSelect.querySelector('option[value="current"]');
      const fldOpt = aiScopeSelect.querySelector('option[value="folder"]');
      const targetDoc = aiModalTargetDocId ? items.find(i => i.id === aiModalTargetDocId) : null;
      const targetFld = aiModalTargetFolderId ? folders.find(f => f.id === aiModalTargetFolderId) : null;
      if (curOpt) curOpt.textContent = targetDoc ? `Document : ${targetDoc.title.slice(0, 28)}` : 'Document actif';
      if (fldOpt) {
        fldOpt.disabled = !targetFld;
        fldOpt.textContent = targetFld ? `Dossier : ${targetFld.name.slice(0, 26)}` : 'Dossier (aucun)';
      }
      let nextScope = opts.scope || 'all';
      if (nextScope === 'folder' && !targetFld) nextScope = 'all';
      if (nextScope === 'current' && !targetDoc) nextScope = 'all';
      aiScopeSelect.value = nextScope;
    }

    refreshAiExportModalPreview();
    aiExportModal.classList.remove('is-closing');
    aiExportModal.classList.add('open');
  }

  async function copyAiContextQuick(opts = {}) {
    const bundle = buildAiContextBundle({ format: 'xml-md', ...opts });
    try {
      await navigator.clipboard.writeText(bundle.text);
      playSound('save');
      showToast(`Copié pour l’IA (${bundle.words} mots · ~${bundle.tokens} tokens)`);
    } catch {
      openAiExportModal(opts);
      aiExportPreview?.select();
    }
  }

  aiScopeSelect?.addEventListener('change', refreshAiExportModalPreview);
  aiFormatSelect?.addEventListener('change', refreshAiExportModalPreview);
  document.getElementById('btnAiExportClose')?.addEventListener('click', () => closeOverlay(aiExportModal));
  aiExportModal?.addEventListener('click', (e) => { if (e.target === aiExportModal) closeOverlay(aiExportModal); });

  document.getElementById('btnAiExportCopy')?.addEventListener('click', async () => {
    if (!lastAiBundle) refreshAiExportModalPreview();
    try {
      await navigator.clipboard.writeText(lastAiBundle.text);
      playSound('save');
      showToast(`Contexte IA copié (~${lastAiBundle.tokens} tokens) — prêt à coller`);
      closeOverlay(aiExportModal);
    } catch {
      aiExportPreview?.focus();
      aiExportPreview?.select();
      document.execCommand('copy');
      showToast('Contexte IA copié dans le presse-papiers');
    }
  });

  document.getElementById('btnAiExportDownload')?.addEventListener('click', () => {
    if (!lastAiBundle) refreshAiExportModalPreview();
    const safeName = (lastAiBundle.title || 'Contexte-Osmium-IA').replace(/[\\/:*?"<>|]+/g, '-');
    postNative({ action: 'saveFile', name: `${safeName} (Contexte IA)`, content: lastAiBundle.text, ext: '.md' });
    closeOverlay(aiExportModal);
  });

  // --- Draw AI Generator Modal (Prompt -> Paste JSON -> Auto-Create) ---
  const drawAiModal = document.getElementById('drawAiModal');
  const drawAiBriefInput = document.getElementById('drawAiBriefInput');
  const drawAiPromptPreview = document.getElementById('drawAiPromptPreview');
  const drawAiJsonInput = document.getElementById('drawAiJsonInput');
  const drawAiStatusPill = document.getElementById('drawAiStatusPill');
  const drawAiPanePrompt = document.getElementById('drawAiPanePrompt');
  const drawAiPaneImport = document.getElementById('drawAiPaneImport');

  function setDrawAiTab(tab) {
    const isPrompt = tab !== 'import';
    if (drawAiPanePrompt) drawAiPanePrompt.style.display = isPrompt ? 'flex' : 'none';
    if (drawAiPaneImport) drawAiPaneImport.style.display = isPrompt ? 'none' : 'flex';
    document.querySelectorAll('#drawAiTabs .seg-btn').forEach(b => b.classList.toggle('active', b.dataset.aiTab === (isPrompt ? 'prompt' : 'import')));
    requestAnimationFrame(() => window.OsmiumLiquid?.syncAllPills?.());
    if (isPrompt) refreshDrawAiPrompt();
    else refreshDrawAiJsonStatus();
  }

  function refreshDrawAiPrompt() {
    if (!drawAiPromptPreview) return;
    drawAiPromptPreview.value = window.OsmiumDraw?.buildDrawAiPrompt?.(drawAiBriefInput?.value || '') || '';
  }

  function refreshDrawAiJsonStatus() {
    if (!drawAiStatusPill || !drawAiJsonInput) return;
    const raw = drawAiJsonInput.value.trim();
    if (!raw) { drawAiStatusPill.textContent = 'Prêt'; return; }
    const res = window.OsmiumDraw?.parseAiDrawPayload?.(raw);
    drawAiStatusPill.textContent = res?.ok ? `${res.elements.length} élément${res.elements.length > 1 ? 's' : ''} détecté${res.elements.length > 1 ? 's' : ''}` : 'JSON invalide';
  }

  function openDrawAiModal() {
    if (!drawAiModal) return;
    setDrawAiTab('prompt');
    drawAiModal.classList.remove('is-closing');
    drawAiModal.classList.add('open');
    setTimeout(() => drawAiBriefInput?.focus(), 40);
  }

  document.getElementById('btnDrawAiGen')?.addEventListener('click', openDrawAiModal);
  document.querySelectorAll('#drawAiTabs .seg-btn').forEach(b => b.addEventListener('click', () => setDrawAiTab(b.dataset.aiTab)));
  drawAiBriefInput?.addEventListener('input', refreshDrawAiPrompt);
  drawAiJsonInput?.addEventListener('input', refreshDrawAiJsonStatus);
  document.getElementById('btnDrawAiGoImport')?.addEventListener('click', () => setDrawAiTab('import'));
  document.getElementById('btnDrawAiClose1')?.addEventListener('click', () => closeOverlay(drawAiModal));
  document.getElementById('btnDrawAiClose2')?.addEventListener('click', () => closeOverlay(drawAiModal));
  drawAiModal?.addEventListener('click', (e) => { if (e.target === drawAiModal) closeOverlay(drawAiModal); });

  document.getElementById('btnDrawAiCopyPrompt')?.addEventListener('click', async () => {
    refreshDrawAiPrompt();
    try {
      await navigator.clipboard.writeText(drawAiPromptPreview.value);
      playSound('save');
      showToast('Prompt copié — collez-le dans ChatGPT, Claude ou Gemini !');
    } catch {
      drawAiPromptPreview?.select();
      document.execCommand('copy');
      showToast('Prompt copié');
    }
    setDrawAiTab('import');
  });

  const handleDrawAiApply = (mode) => {
    const res = window.OsmiumDraw?.parseAiDrawPayload?.(drawAiJsonInput?.value || '');
    if (!res?.ok) {
      playSound('error');
      showToast(res?.error || 'JSON invalide');
      return;
    }
    window.OsmiumDraw?.applyAiDrawPayload?.(res, mode);
    closeOverlay(drawAiModal);
  };
  document.getElementById('btnDrawAiAppend')?.addEventListener('click', () => handleDrawAiApply('append'));
  document.getElementById('btnDrawAiReplace')?.addEventListener('click', () => handleDrawAiApply('replace'));

  document.getElementById('btnHubAiExport')?.addEventListener('click', () => {
    openAiExportModal({ scope: activeFolderId ? 'folder' : 'all', targetFolderId: activeFolderId });
  });
  document.getElementById('btnHubFolderAi')?.addEventListener('click', () => {
    if (activeFolderId) openAiExportModal({ scope: 'folder', targetFolderId: activeFolderId });
  });
  document.getElementById('expAiCopy')?.addEventListener('click', () => {
    exportPopover.classList.remove('open');
    copyAiContextQuick({ scope: 'current', targetDocId: activeId });
  });
  document.getElementById('expAiModal')?.addEventListener('click', () => {
    exportPopover.classList.remove('open');
    openAiExportModal({ scope: 'current', targetDocId: activeId });
  });
  document.getElementById('btnSheetAi')?.addEventListener('click', () => {
    openAiExportModal({ scope: 'current', targetDocId: activeId });
  });
  document.getElementById('btnSlideAi')?.addEventListener('click', () => {
    openAiExportModal({ scope: 'current', targetDocId: activeId });
  });

  const exportPopover = document.getElementById('exportPopover');
  document.getElementById('btnWriteExport').addEventListener('click', (e) => {
    e.stopPropagation();
    if (exportPopover.classList.contains('open') && !exportPopover.classList.contains('is-closing')) {
      closeOverlay(exportPopover);
    } else {
      exportPopover.classList.remove('is-closing');
      exportPopover.classList.add('open');
      window.OsmiumLiquid?.setOriginFromTrigger?.(exportPopover, e.currentTarget);
    }
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#exportPopover') && !e.target.closest('#btnWriteExport')) closeOverlay(exportPopover);
  });

  document.getElementById('expDocx').addEventListener('click', () => {
    exportPopover.classList.remove('open');
    const pg = getCurrentPageConfig();
    postNative({ action: 'exportDocx', name: writeTitle.value, html: getWriteHtml(), orientation: pg.orient });
  });
  function quickSaveWrite(forceSaveAs = false) {
    const item = items.find(i => i.id === activeId);
    const html = getWriteHtml();
    if (item) {
      item.title = writeTitle.value.trim() || item.title || 'Sans titre';
      item.content = html;
      item.updatedAt = Date.now();
      persistNow();
      writeSavePill.textContent = 'Enregistré';
    }
    postNative({
      action: 'saveFile',
      docId: item?.id || '',
      path: (!forceSaveAs && item?.filePath) ? item.filePath : '',
      saveAs: !!forceSaveAs,
      name: writeTitle.value,
      content: html,
      ext: '.osmium'
    });
  }

  document.getElementById('expQuickSave')?.addEventListener('click', () => {
    exportPopover.classList.remove('open');
    quickSaveWrite(false);
  });
  document.getElementById('expOsmium').addEventListener('click', () => {
    exportPopover.classList.remove('open');
    quickSaveWrite(true);
  });
  document.getElementById('expHtml').addEventListener('click', () => {
    exportPopover.classList.remove('open');
    const codeCss = `.osmium-code-wrap{margin:10px 0;border-radius:10px;overflow:hidden;background:#141418;border:1px solid #2e2e36}.osmium-code-head{display:flex;align-items:center;justify-content:space-between;padding:5px 10px;background:#1d1d24;color:#a7a4b5;font-size:11px}.osmium-code-dots{display:inline-flex;gap:5px}.osmium-code-dots span{width:9px;height:9px;border-radius:50%;display:inline-block}.osmium-dot-r{background:#ff5f57}.osmium-dot-y{background:#febc2e}.osmium-dot-g{background:#28c840}.osmium-code-head button{display:none}.osmium-code-head select{background:transparent;border:none;color:inherit}.osmium-code-pre{margin:0;padding:10px 14px;color:#e8e6f0;font-family:Consolas,monospace;font-size:9pt;line-height:1.45;overflow-x:auto}table{width:100%;border-collapse:separate;border-spacing:0;border:1px solid #c6c4ce;border-radius:10px;overflow:hidden;margin:10px 0}th,td{border-top:1px solid #dcd9e0;border-left:1px solid #dcd9e0;padding:6px 10px;vertical-align:top;text-align:left}table>thead:first-of-type>tr:first-child>*,table>colgroup+tbody>tr:first-child>*,table>tbody:first-child>tr:first-child>*{border-top:none}tr>th:first-child:not(.tbl-inner-left),tr>td:first-child:not(.tbl-inner-left){border-left:none}th{background:#f2f1f6;font-weight:600}.tok-kw{color:#c084fc}.tok-str{color:#86efac}.tok-num{color:#fb923c}.tok-fn{color:#60a5fa}.tok-type{color:#facc15}.tok-tag{color:#f472b6}.tok-attr{color:#7dd3fc}.tok-prop{color:#38bdf8}.tok-var{color:#fca5a5}.tok-cm{color:#9c9ca8;opacity:.74;font-style:italic}.tok-op{color:#a1a1aa}`;
    const standalone = `<!DOCTYPE html><html lang="fr"><head><meta charset="utf-8"><title>${escapeHtml(writeTitle.value)}</title><style>body{font-family:system-ui,sans-serif;max-width:800px;margin:40px auto;line-height:1.35;color:#1c1c1a;padding:0 20px}sub,sup{font-size:.74em}${codeCss}</style></head><body>${getWriteHtml()}</body></html>`;
    postNative({ action: 'saveFile', name: writeTitle.value, content: standalone, ext: '.html' });
  });
  document.getElementById('expMd').addEventListener('click', () => {
    exportPopover.classList.remove('open');
    postNative({ action: 'saveFile', name: writeTitle.value, content: htmlToMarkdown(writeEditor), ext: '.md' });
  });
  document.getElementById('expTxt').addEventListener('click', () => {
    exportPopover.classList.remove('open');
    postNative({ action: 'saveFile', name: writeTitle.value, content: getPages().map(p => p.innerText || '').join('\n\n'), ext: '.txt' });
  });

  document.getElementById('btnWritePdf').addEventListener('click', () => {
    clearMultiSelection();
    hideImgFloatBar();
    hideTableFloatBar();
    const pg = getCurrentPageConfig();
    postNative({
      action: 'exportPdf',
      name: writeTitle.value,
      fmt: pg.fmt || 'a4',
      orientation: pg.orient || 'portrait'
    });
  });
  document.getElementById('btnWriteLock').addEventListener('click', () => openLockModal('encrypt', null, 'Chiffrer le document (AES-256-GCM)'));

  function toggleSelectionCase() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) return;
    const t = sel.toString();
    document.execCommand('insertText', false, t === t.toUpperCase() ? t.toLowerCase() : t.toUpperCase());
  }

  // --- Essential Typography, Colors & Link Controls ---
  document.getElementById('fontFamilySelect').addEventListener('change', (e) => {
    focusWriteEditor();
    document.execCommand('fontName', false, e.target.value);
    pushHistorySnapshot(true);
  });
  function applyFontSizePt(pt) {
    const selBefore = window.getSelection();
    const anchorEl = selBefore?.anchorNode ? (selBefore.anchorNode.nodeType === 1 ? selBefore.anchorNode : selBefore.anchorNode.parentElement) : null;
    const activePre = document.activeElement?.closest?.('.osmium-code-pre') || anchorEl?.closest?.('.osmium-code-pre');
    if (activePre && writeEditor.contains(activePre)) {
      setCodeBlockSize(activePre, pt);
      paginatePages();
      pushHistorySnapshot(true);
      writeEditor.dispatchEvent(new Event('input'));
      activePre.focus();
      return;
    }
    focusWriteEditor();
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return;
    if (sel.isCollapsed) {
      const span = document.createElement('span');
      span.style.fontSize = pt;
      span.textContent = '\u200B';
      const range = sel.getRangeAt(0);
      range.insertNode(span);
      const nr = document.createRange();
      nr.setStart(span.firstChild, 1);
      nr.collapse(true);
      sel.removeAllRanges();
      sel.addRange(nr);
    } else {
      document.execCommand('fontSize', false, '7');
      writeEditor.querySelectorAll('font[size="7"]').forEach(f => {
        const s = document.createElement('span');
        s.style.fontSize = pt;
        s.innerHTML = f.innerHTML;
        f.replaceWith(s);
      });
    }
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
  }

  document.getElementById('fontSizeSelect').addEventListener('change', (e) => applyFontSizePt(e.target.value));

  document.getElementById('lineHeightSelect').addEventListener('change', (e) => {
    currentLineHeight = e.target.value;
    const item = items.find(i => i.id === activeId);
    if (item) {
      item.pageConfig = { ...getCurrentPageConfig(), lineHeight: currentLineHeight };
      scheduleSave();
    }
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && sel.rangeCount) {
      const block = (sel.anchorNode.nodeType === 1 ? sel.anchorNode : sel.anchorNode.parentElement)?.closest('p,h1,h2,h3,li,blockquote');
      if (block && writeEditor.contains(block)) block.style.lineHeight = currentLineHeight;
    }
    getPages().forEach(p => { p.style.lineHeight = currentLineHeight; });
    paginatePages();
    pushHistorySnapshot(true);
    showToast(`Interligne ${currentLineHeight}`);
  });

  document.getElementById('paraSpacingSelect').addEventListener('change', (e) => {
    currentParaSpacing = e.target.value;
    const item = items.find(i => i.id === activeId);
    if (item) {
      item.pageConfig = { ...getCurrentPageConfig(), paraSpacing: currentParaSpacing };
      scheduleSave();
    }
    getPages().forEach(p => p.style.setProperty('--para-gap', currentParaSpacing));
    paginatePages();
    showToast('Espacement des paragraphes mis à jour');
  });

  // Link URL Modal
  const linkModal = document.getElementById('linkModal');
  const linkUrlInput = document.getElementById('linkUrlInput');
  let savedLinkRange = null;

  function openLinkModal() {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed) { showToast('Sélectionnez d’abord un mot pour ajouter un lien'); return; }
    savedLinkRange = sel.getRangeAt(0).cloneRange();
    linkUrlInput.value = 'https://';
    linkModal.classList.add('open');
    linkUrlInput.focus();
    linkUrlInput.select();
  }

  document.getElementById('btnWriteLink').addEventListener('click', openLinkModal);
  document.getElementById('btnLinkCancel').addEventListener('click', () => linkModal.classList.remove('open'));
  document.getElementById('btnLinkConfirm').addEventListener('click', () => {
    const url = linkUrlInput.value.trim();
    linkModal.classList.remove('open');
    if (url && savedLinkRange) {
      focusWriteEditor();
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(savedLinkRange);
      document.execCommand('createLink', false, url);
      pushHistorySnapshot(true);
      writeEditor.dispatchEvent(new Event('input'));
      showToast('Lien inséré');
    }
    savedLinkRange = null;
  });

  const colorPopover = document.getElementById('colorPopover');
  const swatchGrid = document.getElementById('swatchGrid');
  const customColorInput = document.getElementById('customColorInput');
  let colorMode = 'foreColor';
  const TEXT_SWATCHES = ['#f2f0eb','#4e93ed','#d97757','#60a5fa','#4ade80','#facc15','#f87171','#c084fc','#a19f98','#1c1c1a','#2563eb','#16a34a'];
  const HL_SWATCHES = ['transparent','rgba(78,147,237,0.30)','rgba(250,204,21,0.32)','rgba(74,222,128,0.28)','rgba(56,189,248,0.30)','rgba(217,119,87,0.32)'];

  function openColorPopover(mode, title, triggerEl) {
    colorMode = mode;
    document.getElementById('colorPopoverTitle').textContent = title;
    swatchGrid.innerHTML = '';
    const list = mode === 'foreColor' ? TEXT_SWATCHES : HL_SWATCHES;
    list.forEach(c => {
      const btn = document.createElement('button');
      btn.className = 'swatch-btn';
      btn.style.background = c === 'transparent' ? 'linear-gradient(135deg,#242421 45%,#f87171 50%,#242421 55%)' : c;
      btn.addEventListener('click', () => {
        focusWriteEditor();
        document.execCommand(colorMode, false, c);
        colorPopover.classList.remove('open');
        writeEditor.dispatchEvent(new Event('input'));
      });
      swatchGrid.appendChild(btn);
    });
    if (colorPopover.classList.contains('open') && !colorPopover.classList.contains('is-closing')) {
      closeOverlay(colorPopover);
    } else {
      colorPopover.classList.remove('is-closing');
      colorPopover.classList.add('open');
      if (triggerEl) window.OsmiumLiquid?.setOriginFromTrigger?.(colorPopover, triggerEl);
    }
  }

  customColorInput?.addEventListener('input', (e) => {
    focusWriteEditor();
    document.execCommand(colorMode, false, e.target.value);
    writeEditor.dispatchEvent(new Event('input'));
  });

  document.getElementById('btnTextColor').addEventListener('click', (e) => { e.stopPropagation(); openColorPopover('foreColor', 'Couleur du texte', e.currentTarget); });
  document.getElementById('btnHighlightColor').addEventListener('click', (e) => { e.stopPropagation(); openColorPopover('hiliteColor', 'Couleur de surlignage', e.currentTarget); });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('#colorPopover') && !e.target.closest('#btnTextColor') && !e.target.closest('#btnHighlightColor')) {
      closeOverlay(colorPopover);
    }
  });

  // --- Page Setup (Format, Orientation, Landscape Split 2, 4 Custom mm Margins) ---
  const pageSetupModal = document.getElementById('pageSetupModal');
  function applyPageConfig(cfg) {
    const c = getCurrentPageConfig(cfg);
    const wantsSplit = c.orient === 'landscape-split';
    const hasSplit = !!writeEditor.querySelector('.osmium-split-divider');
    const hasHalfCard = !!writeEditor.querySelector('.osmium-half-card');
    const layoutSel = document.getElementById('pageLayoutSelect');
    if (layoutSel) layoutSel.value = c.orient || 'portrait';
    const splitBtn = document.getElementById('btnSplitDistinct');
    if (splitBtn) {
      splitBtn.style.display = wantsSplit ? 'inline-flex' : 'none';
      const distinctOn = c.splitDistinct !== false;
      splitBtn.classList.toggle('on', distinctOn);
    }
    const lhSel = document.getElementById('lineHeightSelect');
    if (lhSel) lhSel.value = c.lineHeight || '1.15';
    const psSel = document.getElementById('paraSpacingSelect');
    if (psSel) psSel.value = c.paraSpacing || '0pt';

    if (wantsSplit !== hasSplit || (wantsSplit && !hasHalfCard)) {
      const wasFocused = writeEditor.contains(document.activeElement);
      const pos = wasFocused ? getCaretPosInfo() : null;
      const html = getWriteHtml();
      setWriteHtml(html, c);
      if (pos) restoreCaretPosInfo(pos);
    } else {
      getPages().forEach(p => stylePageEl(p, c));
      paginatePages();
    }
    renderPageRail();
  }
  function setQuickOrient(orient) {
    const cfg = getCurrentPageConfig({ orient });
    const item = items.find(i => i.id === activeId);
    if (item) {
      item.pageConfig = cfg;
      item.content = getWriteHtml();
      scheduleSave();
    }
    applyPageConfig(cfg);
    const label = orient === 'landscape-split' ? 'Paysage (divisé par 2)' : orient === 'landscape' ? 'Paysage' : 'Portrait';
    showToast(`Mise en page : ${label}`);
  }
  document.getElementById('pageLayoutSelect')?.addEventListener('change', (e) => setQuickOrient(e.target.value));
  document.getElementById('btnSplitDistinct')?.addEventListener('click', () => {
    const cur = getCurrentPageConfig();
    const cfg = getCurrentPageConfig({ splitDistinct: cur.splitDistinct === false });
    const item = items.find(i => i.id === activeId);
    if (item) { item.pageConfig = cfg; scheduleSave(); }
    applyPageConfig(cfg);
    showToast(cfg.splitDistinct ? '2 pages visuellement séparées' : 'Feuille pliée continue');
  });
  document.querySelectorAll('[data-mpreset]').forEach(btn => {
    btn.addEventListener('click', () => {
      const v = btn.dataset.mpreset;
      document.getElementById('pgMTop').value = v;
      document.getElementById('pgMBottom').value = v;
      document.getElementById('pgMLeft').value = v;
      document.getElementById('pgMRight').value = v;
    });
  });
  const pgOrientEl = document.getElementById('pgOrient');
  const pgSplitRowEl = document.getElementById('pgSplitRow');
  pgOrientEl?.addEventListener('change', () => {
    if (pgSplitRowEl) pgSplitRowEl.style.display = pgOrientEl.value === 'landscape-split' ? 'flex' : 'none';
  });
  document.getElementById('btnPageSetup').addEventListener('click', () => {
    const c = getCurrentPageConfig();
    document.getElementById('pgFormat').value = c.fmt || 'a4';
    document.getElementById('pgOrient').value = c.orient || 'portrait';
    const pgSplitSel = document.getElementById('pgSplitDistinct');
    if (pgSplitSel) pgSplitSel.value = c.splitDistinct === false ? 'fold' : 'distinct';
    if (pgSplitRowEl) pgSplitRowEl.style.display = (c.orient === 'landscape-split') ? 'flex' : 'none';
    document.getElementById('pgMTop').value = c.mTop ?? 20;
    document.getElementById('pgMBottom').value = c.mBottom ?? 20;
    document.getElementById('pgMLeft').value = c.mLeft ?? 22;
    document.getElementById('pgMRight').value = c.mRight ?? 22;
    pageSetupModal.classList.add('open');
  });
  document.getElementById('btnPageCancel').addEventListener('click', () => pageSetupModal.classList.remove('open'));
  document.getElementById('btnPageApply').addEventListener('click', () => {
    const clampM = (id) => Math.min(60, Math.max(5, parseInt(document.getElementById(id).value, 10) || 20));
    const cfg = getCurrentPageConfig({
      fmt: document.getElementById('pgFormat').value,
      orient: document.getElementById('pgOrient').value,
      splitDistinct: (document.getElementById('pgSplitDistinct')?.value || 'distinct') === 'distinct',
      mTop: clampM('pgMTop'),
      mBottom: clampM('pgMBottom'),
      mLeft: clampM('pgMLeft'),
      mRight: clampM('pgMRight')
    });
    const item = items.find(i => i.id === activeId);
    if (item) { item.pageConfig = cfg; scheduleSave(); }
    applyPageConfig(cfg);
    pageSetupModal.classList.remove('open');
    const oLabel = cfg.orient === 'landscape-split' ? 'Paysage ÷2' : cfg.orient === 'landscape' ? 'Paysage' : 'Portrait';
    showToast(`Page : ${cfg.fmt.toUpperCase()} · ${oLabel} • ${cfg.mTop}/${cfg.mLeft} mm`);
  });

  // --- Built-in Block ASCII Title Generator ---
  const ASCII_FONT = {
    A:[' ▄▀▄ ','█   █','█████','█   █','█   █'], B:['████ ','█   █','████ ','█   █','████ '],
    C:[' ████','█    ','█    ','█    ',' ████'], D:['████ ','█   █','█   █','█   █','████ '],
    E:['█████','█    ','████ ','█    ','█████'], F:['█████','█    ','████ ','█    ','█    '],
    G:[' ████','█    ','█  ██','█   █',' ████'], H:['█   █','█   █','█████','█   █','█   █'],
    I:['███',' █ ',' █ ',' █ ','███'], J:['  ███','    █','    █','█   █',' ███ '],
    K:['█  ▄▀','█▄▀  ','██   ','█ ▀▄ ','█   █'], L:['█    ','█    ','█    ','█    ','█████'],
    M:['█▄ ▄█','█ █ █','█   █','█   █','█   █'], N:['█▄  █','█ █ █','█  ██','█   █','█   █'],
    O:[' ███ ','█   █','█   █','█   █',' ███ '], P:['████ ','█   █','████ ','█    ','█    '],
    Q:[' ███ ','█   █','█   █','█  ▀▄',' ███▀'], R:['████ ','█   █','████ ','█ ▀▄ ','█   █'],
    S:[' ████','█    ',' ███ ','    █','████ '], T:['█████','  █  ','  █  ','  █  ','  █  '],
    U:['█   █','█   █','█   █','█   █',' ███ '], V:['█   █','█   █','█   █',' ▀▄▀ ','  ▀  '],
    W:['█   █','█   █','█ █ █','██ ██','█   █'], X:['█   █',' ▀▄▀ ','  █  ',' ▄▀▄ ','█   █'],
    Y:['█   █',' ▀▄▀ ','  █  ','  █  ','  █  '], Z:['█████','   ▄▀','  █  ','▄▀   ','█████'],
    '0':[' ███ ','█  ██','█ █ █','██  █',' ███ '], '1':[' ▄█ ','  █ ','  █ ','  █ ',' ███'],
    '2':['████ ','    █',' ███ ','█    ','█████'], '3':['████ ','    █',' ███ ','    █','████ '],
    '4':['█  █ ','█  █ ','█████','   █ ','   █ '], '5':['█████','█    ','████ ','    █','████ '],
    '6':[' ████','█    ','████ ','█   █',' ████'], '7':['█████','   ▄▀','  █  ',' █   ','█    '],
    '8':[' ███ ','█   █',' ███ ','█   █',' ███ '], '9':[' ████','█   █',' ████','    █','████ '],
    ' ':['  ','  ','  ','  ','  '], '-':['     ','     ','█████','     ','     '],
    '!':['█','█','█',' ','█']
  };
  function renderAsciiArt(txt) {
    const clean = (txt || 'OSMIUM').toUpperCase();
    const lines = ['', '', '', '', ''];
    for (const ch of clean) {
      const g = ASCII_FONT[ch] || ASCII_FONT[' '];
      for (let r = 0; r < 5; r++) lines[r] += g[r] + ' ';
    }
    return lines.join('\n');
  }
  const asciiModal = document.getElementById('asciiModal');
  const asciiTextInput = document.getElementById('asciiTextInput');
  const asciiPreview = document.getElementById('asciiPreview');
  const asciiColorInput = document.getElementById('asciiColorInput');
  function openAsciiModal() {
    asciiTextInput.value = 'OSMIUM';
    asciiPreview.textContent = renderAsciiArt(asciiTextInput.value);
    asciiPreview.style.color = asciiColorInput.value;
    asciiModal.classList.add('open');
    asciiTextInput.focus();
    asciiTextInput.select();
  }
  asciiTextInput.addEventListener('input', () => { asciiPreview.textContent = renderAsciiArt(asciiTextInput.value); });
  asciiColorInput.addEventListener('input', () => { asciiPreview.style.color = asciiColorInput.value; });
  document.getElementById('btnAsciiTitle').addEventListener('click', openAsciiModal);
  document.getElementById('btnAsciiCancel').addEventListener('click', () => asciiModal.classList.remove('open'));
  document.getElementById('btnAsciiInsert').addEventListener('click', () => {
    const art = renderAsciiArt(asciiTextInput.value);
    const col = asciiColorInput.value || '#4e93ed';
    asciiModal.classList.remove('open');
    focusWriteEditor();
    document.execCommand('insertHTML', false, `<pre class="osmium-ascii" style="color:${col};border-color:${col}55">${escapeHtml(art)}</pre><p><br></p>`);
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
    playSound('script');
  });

  // Find & Replace
  document.getElementById('btnWriteFind').addEventListener('click', () => {
    findBar.classList.toggle('hidden');
    if (!findBar.classList.contains('hidden')) document.getElementById('findInput').focus();
  });
  document.getElementById('btnCloseFind').addEventListener('click', () => findBar.classList.add('hidden'));
  document.getElementById('btnFindNext').addEventListener('click', () => { const q = document.getElementById('findInput').value; if (q) window.find(q, false, false, true); });
  document.getElementById('btnReplaceOne').addEventListener('click', () => {
    const q = document.getElementById('findInput').value, r = document.getElementById('replaceInput').value;
    const sel = window.getSelection();
    if (sel && sel.toString() === q) document.execCommand('insertText', false, r);
    else if (q) window.find(q, false, false, true);
  });
  document.getElementById('btnReplaceAll').addEventListener('click', () => {
    const q = document.getElementById('findInput').value, r = document.getElementById('replaceInput').value;
    if (!q) return;
    const walker = document.createTreeWalker(writeEditor, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    let count = 0;
    nodes.forEach(n => {
      if (n.textContent.includes(q)) {
        count += n.textContent.split(q).length - 1;
        n.textContent = n.textContent.split(q).join(r);
      }
    });
    pushHistorySnapshot(true);
    writeEditor.dispatchEvent(new Event('input'));
    showToast(`${count} occurrence${count > 1 ? 's' : ''} remplacée${count > 1 ? 's' : ''}`);
  });

  // --- OSMIUM SHEET PRO (Powered by sheet.js) ---
  const sheetTitle = document.getElementById('sheetTitle');
  window.OsmiumSheet.init({
    save: () => scheduleSave(),
    postNative,
    playSound,
    showToast,
    escapeHtml,
    triggerImagePicker
  });

  function openSheet(item) {
    window.OsmiumSheet.open(item);
    switchView('sheet');
  }

  sheetTitle.addEventListener('input', () => {
    const item = items.find(i => i.id === activeId);
    if (item) {
      item.title = sheetTitle.value.trim() || 'Feuille';
      item.updatedAt = Date.now();
      syncSidebarTitle(item.id, item.title);
      postNative({ action: 'setTitle', title: `${item.title} — Osmium` });
      scheduleSave();
    }
  });

  // --- OSMIUM SLIDE ---
  const slideTitle = document.getElementById('slideTitle');
  const slideThumbs = document.getElementById('slideThumbs');
  const slideCanvas = document.getElementById('slideCanvas');
  const slideTitleEdit = document.getElementById('slideTitleEdit');
  const slideBodyEdit = document.getElementById('slideBodyEdit');
  const slideImagePreview = document.getElementById('slideImagePreview');
  const slideThemeSelect = document.getElementById('slideThemeSelect');
  let activeSlideIdx = 0;

  function openSlide(item) {
    slideTitle.value = item.title;
    activeSlideIdx = 0;
    slideThemeSelect.value = item.theme || 'dark';
    applySlideTheme(item.theme || 'dark');
    renderSlides(item);
    switchView('slide');
  }

  function applySlideTheme(theme) {
    slideCanvas.classList.remove('theme-ivory', 'theme-midnight');
    if (theme === 'ivory') slideCanvas.classList.add('theme-ivory');
    if (theme === 'midnight') slideCanvas.classList.add('theme-midnight');
  }

  slideThemeSelect.addEventListener('change', () => {
    const item = items.find(i => i.id === activeId);
    if (!item) return;
    item.theme = slideThemeSelect.value;
    applySlideTheme(item.theme);
    scheduleSave();
  });

  slideTitle.addEventListener('input', () => {
    const item = items.find(i => i.id === activeId);
    if (item) {
      item.title = slideTitle.value.trim() || 'Présentation';
      item.updatedAt = Date.now();
      syncSidebarTitle(item.id, item.title);
      postNative({ action: 'setTitle', title: `${item.title} — Osmium` });
      scheduleSave();
    }
  });

  function renderSlides(item) {
    slideThumbs.innerHTML = '';
    item.slides.forEach((s, idx) => {
      const th = document.createElement('div');
      th.className = 'slide-thumb tactile' + (idx === activeSlideIdx ? ' active' : '');
      th.innerHTML = `<div style="font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${idx + 1}. ${escapeHtml(s.title)}</div><div style="font-size:9px;color:var(--text-muted)">Diapo ${idx + 1}</div>`;
      th.addEventListener('click', () => { activeSlideIdx = idx; renderSlides(item); });
      slideThumbs.appendChild(th);
    });
    const cur = item.slides[activeSlideIdx] || { title: '', body: '' };
    slideTitleEdit.textContent = cur.title;
    slideBodyEdit.textContent = cur.body;
    if (cur.image) {
      slideImagePreview.src = cur.image;
      slideImagePreview.style.display = 'block';
    } else {
      slideImagePreview.style.display = 'none';
    }
  }

  [slideTitleEdit, slideBodyEdit].forEach(el => {
    el.addEventListener('input', () => {
      const item = items.find(i => i.id === activeId);
      if (!item || !item.slides[activeSlideIdx]) return;
      item.slides[activeSlideIdx].title = slideTitleEdit.textContent;
      item.slides[activeSlideIdx].body = slideBodyEdit.textContent;
      item.updatedAt = Date.now();
      scheduleSave();
    });
  });

  document.getElementById('btnSlideImg').addEventListener('click', () => triggerImagePicker('slide'));
  document.getElementById('btnAddSlide').addEventListener('click', () => {
    const item = items.find(i => i.id === activeId);
    if (!item) return;
    item.slides.push({ title: 'Nouvelle diapositive', body: 'Contenu...' });
    activeSlideIdx = item.slides.length - 1;
    scheduleSave();
    renderSlides(item);
  });
  document.getElementById('btnDupSlide').addEventListener('click', () => {
    const item = items.find(i => i.id === activeId);
    if (!item) return;
    item.slides.splice(activeSlideIdx + 1, 0, { ...item.slides[activeSlideIdx] });
    activeSlideIdx++;
    scheduleSave();
    renderSlides(item);
  });
  document.getElementById('btnDelSlide').addEventListener('click', () => {
    const item = items.find(i => i.id === activeId);
    if (!item || item.slides.length <= 1) return;
    item.slides.splice(activeSlideIdx, 1);
    activeSlideIdx = Math.max(0, activeSlideIdx - 1);
    scheduleSave();
    renderSlides(item);
  });
  document.getElementById('btnSlidePptx').addEventListener('click', () => {
    const item = items.find(i => i.id === activeId);
    if (!item) return;
    postNative({ action: 'exportPptx', name: slideTitle.value, slides: item.slides || [] });
  });
  document.getElementById('btnPresent').addEventListener('click', () => { if (slideCanvas.requestFullscreen) slideCanvas.requestFullscreen(); });

  // --- OSMIUM DRAW ---
  function openDraw(item) {
    switchView('draw');
    window.OsmiumDraw?.open(item);
  }

  window.OsmiumDraw?.init({
    scheduleSave,
    postNative,
    triggerImagePicker,
    showToast,
    playSound,
    openAiExport: (drawDoc) => openAiExportModal({ scope: 'current', targetDocId: drawDoc?.id || activeId }),
    syncTitle: (id, title) => {
      syncSidebarTitle(id, title);
      postNative({ action: 'setTitle', title: `${title} — Osmium` });
    },
    insertIntoWrite: (dataUrl, title) => {
      let targetWrite = items.find(i => i.type === 'write');
      if (!targetWrite) {
        targetWrite = { id: `w_${Date.now()}`, type: 'write', title: title || 'Document avec schéma', updatedAt: Date.now(), pinned: false, content: '<p></p>' };
        items.unshift(targetWrite);
      }
      targetWrite.content = (targetWrite.content || '<p></p>') + `<p><img class="osmium-img" src="${dataUrl}" style="width:75%" alt="${escapeHtml(title || 'Schéma Draw')}" /></p><p><br></p>`;
      targetWrite.updatedAt = Date.now();
      persistNow();
      openItem(targetWrite.id);
      playSound('save');
      showToast(`Schéma inséré dans « ${targetWrite.title} »`);
    }
  });

  // --- Spotlight Command Palette (Ctrl+K) with Keyboard Navigation ---
  const spotlightModal = document.getElementById('spotlightModal');
  const spotlightInput = document.getElementById('spotlightInput');
  const spotlightList = document.getElementById('spotlightList');
  let spotEntries = [];
  let spotActiveIdx = 0;

  function syncSpotlightActive() {
    const btns = spotlightList.querySelectorAll('.spot-item');
    btns.forEach((b, idx) => {
      const on = idx === spotActiveIdx;
      b.classList.toggle('active', on);
      if (on) b.scrollIntoView?.({ block: 'nearest' });
    });
  }

  function openSpotlight() {
    spotlightModal.classList.remove('is-closing');
    spotlightModal.classList.add('open');
    spotlightInput.value = '';
    spotActiveIdx = 0;
    renderSpotlight('');
    spotlightInput.focus();
  }
  document.getElementById('btnSpotlight').addEventListener('click', openSpotlight);
  spotlightModal.addEventListener('click', (e) => { if (e.target === spotlightModal) closeOverlay(spotlightModal); });
  spotlightInput.addEventListener('input', () => {
    spotActiveIdx = 0;
    renderSpotlight(spotlightInput.value);
  });
  spotlightInput.addEventListener('keydown', (e) => {
    if (!spotEntries.length) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      spotActiveIdx = (spotActiveIdx + 1) % spotEntries.length;
      syncSpotlightActive();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      spotActiveIdx = (spotActiveIdx - 1 + spotEntries.length) % spotEntries.length;
      syncSpotlightActive();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = spotEntries[spotActiveIdx];
      if (chosen) {
        closeOverlay(spotlightModal);
        chosen.run();
      }
    }
  });

  function renderSpotlight(query) {
    const q = query.trim().toLowerCase();
    const actions = [
      { label: 'Exporter tout l’espace pour IA (ChatGPT / Claude / Gemini)', hint: 'Export IA', run: () => openAiExportModal({ scope: 'all' }) },
      { label: 'Copier tout l’espace Osmium pour l’IA', hint: 'Presse-papiers IA', run: () => copyAiContextQuick({ scope: 'all' }) },
      ...(activeId ? [{ label: 'Copier le document actif pour l’IA', hint: 'Prompt IA', run: () => copyAiContextQuick({ scope: 'current', targetDocId: activeId }) }] : []),
      { label: 'Nouveau dossier', hint: 'Organisation', run: () => openFolderModal('create') },
      { label: 'Write : Plan du document & Objectif', hint: 'Sommaire', run: () => { if (!document.getElementById('view-write').classList.contains('active')) { const w = items.find(i => i.type === 'write'); if (w) openItem(w.id); } document.getElementById('btnWriteOutline')?.click(); } },
      { label: 'Write : Mode Focus Paragraphe', hint: 'Focus', run: () => { document.getElementById('btnWriteTypewriter')?.click(); } },
      { label: 'Nouveau Osmium Write', hint: 'Traitement de texte', run: () => createItem('write') },
      { label: 'Nouveau Osmium Sheet', hint: 'Tableur', run: () => createItem('sheet') },
      { label: 'Nouveau Osmium Slide', hint: 'Présentation', run: () => createItem('slide') },
      { label: 'Nouveau Osmium Draw', hint: 'Dessin & maquette', run: () => createItem('draw') },
      { label: 'Ouvrir un fichier (.osmium / .osmiumlock / .csv)', hint: 'Ctrl+O', run: () => postNative({ action: 'openFile' }) },
      { label: 'Retour à l’Accueil Hub', hint: 'Hub', run: () => switchView('hub') },
      { label: soundEnabled ? 'Couper les micro-sons' : 'Activer les micro-sons', hint: 'Audio', run: () => swUiSound.click() },
      { label: uiLightTheme ? 'Passer en thème Sombre' : 'Passer en thème Clair', hint: 'Thème UI', run: toggleUiThemeAction },
      { label: 'Paramètres Osmium', hint: 'Réglages', run: () => { syncSettingsUi(); settingsModal.classList.remove('is-closing'); settingsModal.classList.add('open'); } }
    ];
    const folderEntries = folders.map(f => ({ label: `Dossier : ${f.name}`, hint: 'DOSSIER', run: () => { activeFolderId = f.id; switchView('hub'); } }));
    const docEntries = items.map(it => ({ label: it.title, hint: it.type.toUpperCase(), run: () => openItem(it.id) }));
    const all = [...folderEntries, ...docEntries, ...actions].filter(e => !q || e.label.toLowerCase().includes(q) || e.hint.toLowerCase().includes(q));

    spotEntries = all.slice(0, 10);
    if (spotActiveIdx >= spotEntries.length) spotActiveIdx = 0;

    spotlightList.innerHTML = '';
    if (!spotEntries.length) {
      const empty = document.createElement('div');
      empty.style.cssText = 'padding:18px 12px;text-align:center;font-size:12px;color:var(--text-muted)';
      empty.textContent = 'Aucune commande ni document correspondant.';
      spotlightList.appendChild(empty);
      return;
    }
    spotEntries.forEach((entry, idx) => {
      const btn = document.createElement('button');
      btn.className = 'spot-item tactile' + (idx === spotActiveIdx ? ' active' : '');
      btn.innerHTML = `<span>${escapeHtml(entry.label)}</span><span style="font-size:11px;color:var(--text-muted)">${escapeHtml(entry.hint)}</span>`;
      btn.addEventListener('mouseenter', () => { spotActiveIdx = idx; syncSpotlightActive(); });
      btn.addEventListener('click', () => { closeOverlay(spotlightModal); entry.run(); });
      spotlightList.appendChild(btn);
    });
    window.OsmiumLiquid?.staggerChildren?.(spotlightList, '.spot-item', 8);
  }

  // --- Security Lock Modal ---
  const lockModal = document.getElementById('lockModal');
  const lockPass = document.getElementById('lockPasswordInput');
  function openLockModal(mode, path, title) {
    lockMode = mode;
    pendingDecryptPath = path;
    document.getElementById('lockModalTitle').textContent = title;
    lockPass.value = '';
    lockModal.classList.remove('is-closing');
    lockModal.classList.add('open');
    lockPass.focus();
  }
  document.getElementById('btnLockCancel').addEventListener('click', () => closeOverlay(lockModal));
  document.getElementById('btnLockConfirm').addEventListener('click', () => {
    const pwd = lockPass.value;
    closeOverlay(lockModal);
    if (lockMode === 'encrypt') postNative({ action: 'saveEncrypted', name: writeTitle.value, content: getWriteHtml(), password: pwd });
    else if (lockMode === 'decrypt') postNative({ action: 'decryptFile', path: pendingDecryptPath, password: pwd });
  });

  // --- Global Keyboard Shortcuts ---
  document.addEventListener('keydown', (e) => {
    const inWrite = document.getElementById('view-write').classList.contains('active');
    const inSheet = document.getElementById('view-sheet').classList.contains('active');
    const inDraw = document.getElementById('view-draw')?.classList.contains('active');
    const inWritePage = !!document.activeElement?.closest?.('#writeEditor');
    const inCodePre = !!(document.activeElement?.closest?.('.osmium-code-pre') || window.getSelection()?.anchorNode?.parentElement?.closest?.('.osmium-code-pre'));
    const key = e.key.toLowerCase();

    if (e.ctrlKey && e.shiftKey && key === 'k' && inWrite && inWritePage) { e.preventDefault(); openLinkModal(); }
    else if (e.ctrlKey && e.shiftKey && key === 'n') { e.preventDefault(); createItem('write'); showToast('Nouveau document Write créé'); }
    else if (e.ctrlKey && key === 'k') { e.preventDefault(); openSpotlight(); }
    else if (inDraw && window.OsmiumDraw?.handleKeydown?.(e)) { return; }
    else if (e.key === 'Escape') {
      closeOverlay(spotlightModal);
      closeOverlay(drawAiModal);
      closeOverlay(aiExportModal);
      closeOverlay(lockModal);
      closeOverlay(renameModal);
      closeOverlay(folderModal);
      closeOverlay(moveFolderModal);
      closeOverlay(pageSetupModal);
      closeOverlay(asciiModal);
      closeOverlay(settingsModal);
      closeOverlay(defModal);
      closeOverlay(linkModal);
      closeOverlay(document.getElementById('chartModal'));
      closeOverlay(document.getElementById('condModal'));
      closeOverlay(collabModal);
      closeOverlay(ctxMenu);
      closeOverlay(slashMenu);
      hideImgFloatBar();
      hideTableFloatBar();
      clearMultiSelection();
    } else if (e.altKey && !e.ctrlKey && !e.shiftKey && inWrite && (inWritePage || selectedBlocks.length > 0) && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault();
      moveBlockGroup(e.key === 'ArrowUp' ? -1 : 1);
    } else if (e.ctrlKey && key === 'z' && inSheet) {
      e.preventDefault(); window.OsmiumSheet.undo();
    } else if (e.ctrlKey && key === 'y' && inSheet) {
      e.preventDefault(); window.OsmiumSheet.redo();
    } else if (e.ctrlKey && key === 'z' && inWrite && inWritePage) {
      e.preventDefault();
      if (e.shiftKey) performRedo();
      else performUndo();
    } else if (e.ctrlKey && !e.altKey && !e.shiftKey && key === 'a' && inWrite && inCodePre) {
      e.preventDefault();
      const cp = document.activeElement?.closest?.('.osmium-code-pre') || window.getSelection()?.anchorNode?.parentElement?.closest?.('.osmium-code-pre');
      selectCodeBlockAll(cp);
    } else if (e.ctrlKey && key === 'y' && inWrite && inWritePage) {
      e.preventDefault();
      performRedo();
    } else if (e.ctrlKey && e.shiftKey && key === 'h' && inWrite && inWritePage && !inCodePre) {
      e.preventDefault();
      document.execCommand('hiliteColor', false, 'rgba(250, 204, 21, 0.34)');
      updateWriteToolbarState();
      pushHistorySnapshot(true);
      playSound('script');
    } else if (e.ctrlKey && e.shiftKey && key === 's' && inWrite && inWritePage && !inCodePre) {
      e.preventDefault(); document.execCommand('strikeThrough'); updateWriteToolbarState(); pushHistorySnapshot(true);
    } else if (e.ctrlKey && e.shiftKey && key === 'l' && inWrite && inWritePage && !inCodePre) {
      e.preventDefault(); document.execCommand('insertUnorderedList'); updateWriteToolbarState(); pushHistorySnapshot(true);
    } else if (e.ctrlKey && key === 'b' && inWrite && inWritePage && !inCodePre) {
      e.preventDefault(); document.execCommand('bold'); updateWriteToolbarState(); pushHistorySnapshot(true);
    } else if (e.ctrlKey && key === 'i' && inWrite && inWritePage && !inCodePre) {
      e.preventDefault(); document.execCommand('italic'); updateWriteToolbarState(); pushHistorySnapshot(true);
    } else if (e.ctrlKey && key === 'u' && inWrite && inWritePage && !inCodePre) {
      e.preventDefault(); document.execCommand('underline'); updateWriteToolbarState(); pushHistorySnapshot(true);
    } else if (e.ctrlKey && key === 'l' && inWrite && inWritePage && !inCodePre) {
      e.preventDefault(); document.execCommand('justifyLeft'); updateWriteToolbarState(); pushHistorySnapshot(true);
    } else if (e.ctrlKey && key === 'e' && inWrite && inWritePage && !inCodePre) {
      e.preventDefault(); document.execCommand('justifyCenter'); updateWriteToolbarState(); pushHistorySnapshot(true);
    } else if (e.ctrlKey && key === 'r' && inWrite && inWritePage && !inCodePre) {
      e.preventDefault(); document.execCommand('justifyRight'); updateWriteToolbarState(); pushHistorySnapshot(true);
    } else if (e.ctrlKey && key === 'j' && inWrite && inWritePage && !inCodePre) {
      e.preventDefault(); document.execCommand('justifyFull'); updateWriteToolbarState(); pushHistorySnapshot(true);
    } else if (e.ctrlKey && ['1', '2', '3', '0'].includes(e.key) && inWrite && inWritePage && !inCodePre) {
      e.preventDefault();
      const tag = e.key === '0' ? '<P>' : `<H${e.key}>`;
      document.execCommand('formatBlock', false, tag);
      updateWriteToolbarState();
      pushHistorySnapshot(true);
    } else if (e.ctrlKey && (e.key === ']' || e.key === '[') && inWrite && inWritePage) {
      e.preventDefault();
      const sel = document.getElementById('fontSizeSelect');
      const nextIdx = Math.max(0, Math.min(sel.options.length - 1, sel.selectedIndex + (e.key === ']' ? 1 : -1)));
      sel.selectedIndex = nextIdx;
      applyFontSizePt(sel.value);
    } else if (e.ctrlKey && e.key === ' ' && inWrite && inWritePage && !inCodePre) {
      e.preventDefault(); document.execCommand('removeFormat'); updateWriteToolbarState(); pushHistorySnapshot(true);
    } else if (e.ctrlKey && key === 'h' && inWrite) {
      e.preventDefault();
      findBar.classList.remove('hidden');
      document.getElementById('replaceInput').focus();
    } else if (e.ctrlKey && !e.shiftKey && !e.altKey && key === 's' && inWrite) {
      e.preventDefault(); quickSaveWrite(false);
    } else if (e.ctrlKey && key === 'p' && inWrite) {
      e.preventDefault(); document.getElementById('btnWritePdf').click();
    } else if (e.ctrlKey && e.key === 'PageDown' && inWrite) {
      e.preventDefault();
      const pages = getPages();
      const idx = Math.min(pages.length - 1, pages.indexOf(getActivePage()) + 1);
      getSheetOfPage(pages[idx])?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (pages[idx]) placeCaretAtStart(pages[idx]);
    } else if (e.ctrlKey && e.key === 'PageUp' && inWrite) {
      e.preventDefault();
      const pages = getPages();
      const idx = Math.max(0, pages.indexOf(getActivePage()) - 1);
      getSheetOfPage(pages[idx])?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (pages[idx]) placeCaretAtStart(pages[idx]);
    } else if (e.ctrlKey && e.key === 'Home' && inWrite) {
      e.preventDefault();
      const first = getPages()[0];
      getSheetOfPage(first)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if (first) placeCaretAtStart(first);
    } else if (e.ctrlKey && e.key === 'End' && inWrite) {
      e.preventDefault();
      const pages = getPages();
      const last = pages[pages.length - 1];
      getSheetOfPage(last)?.scrollIntoView({ behavior: 'smooth', block: 'end' });
      if (last) placeCaretAtEnd(last);
    } else if (e.ctrlKey && key === 'o') { e.preventDefault(); postNative({ action: 'openFile' }); }
    else if (e.ctrlKey && e.key === ',') { e.preventDefault(); document.execCommand('subscript', false, null); pushHistorySnapshot(true); }
    else if (e.ctrlKey && e.key === '.') { e.preventDefault(); document.execCommand('superscript', false, null); pushHistorySnapshot(true); }
    else if (e.ctrlKey && (key === 'f' || key === 'h') && inWrite) {
      e.preventDefault();
      findBar.classList.remove('hidden');
      const fInp = document.getElementById('findInput');
      const selStr = (window.getSelection()?.toString() || '').trim();
      if (selStr && !selStr.includes('\n')) fInp.value = selStr;
      if (key === 'h') document.getElementById('replaceInput').focus();
      else { fInp.focus(); fInp.select(); }
    } else if (e.key === 'F11') { e.preventDefault(); document.getElementById('sidebar').classList.toggle('collapsed'); }
    else if (document.fullscreenElement === slideCanvas) {
      const item = items.find(i => i.id === activeId);
      if (!item) return;
      if (e.key === 'ArrowRight' || e.key === ' ') { activeSlideIdx = Math.min(item.slides.length - 1, activeSlideIdx + 1); renderSlides(item); }
      else if (e.key === 'ArrowLeft') { activeSlideIdx = Math.max(0, activeSlideIdx - 1); renderSlides(item); }
    }
  });

  document.addEventListener('keyup', (e) => {
    window.OsmiumDraw?.handleKeyup?.(e);
  });

  syncSettingsUi();
  syncAutoScriptUi();
  loadStore();
  renderHub();
  postNative({ action: 'requestRam' });
  requestAnimationFrame(() => window.OsmiumLiquid?.syncAllPills?.());
})();
