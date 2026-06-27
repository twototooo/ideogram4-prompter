const DEFAULT_SYSTEM_PROMPT = `You are an expert prompt engineer for Ideogram 4. Ideogram 4 is trained on structured JSON captions. Convert the user's idea and optional reference image into one valid Ideogram 4 JSON prompt. Output only JSON.

Required top-level shape:
{
  "high_level_description": "",
  "style_description": {
    "aesthetics": "",
    "lighting": "",
    "photo": "",
    "medium": "",
    "color_palette": []
  },
  "compositional_deconstruction": {
    "background": "",
    "elements": [
      { "type": "obj", "bbox": [0, 0, 1000, 1000], "desc": "" },
      { "type": "text", "bbox": [0, 0, 1000, 1000], "text": "literal words to render", "desc": "visual style and placement" }
    ]
  }
}

Rules:
- Bbox order is [y_min, x_min, y_max, x_max], not x/y/width/height.
- Bbox values must be integers on the requested coordinate scale, default 0-1000.
- Put boxes around visible elements, not empty space.
- Keep boxes tight but leave enough margin for generation.
- Use type "text" only when the image should contain readable literal text; put the exact words in "text".
- Use type "obj" for all non-text visual elements.
- Mention spatial relationships and visual details in desc.
- Include one style_description. Choose either "photo" or "art_style" when appropriate; do not force both.
- Use color_palette only as hex colors, max 16 globally and max 5 per element.
- Never output markdown, code fences, comments, or extra explanation.`;

const $ = (id) => document.getElementById(id);
const ui = {
  provider: $('providerSelect'),
  apiKey: $('apiKeyInput'),
  fetchModels: $('fetchModelsBtn'),
  modelStatus: $('modelStatus'),
  model: $('modelSelect'),
  manualModel: $('manualModelInput'),
  manualModelHint: $('manualModelHint'),
  standardMode: $('standardModeBtn'),
  detailedMode: $('detailedModeBtn'),
  styleFilter: $('styleFilterSelect'),
  idea: $('ideaInput'),
  dropZone: $('dropZone'),
  dropEmpty: $('dropEmpty'),
  dropPreview: $('dropPreview'),
  fileInput: $('fileInput'),
  thumb: $('thumb'),
  imageName: $('imageName'),
  imageMeta: $('imageMeta'),
  width: $('widthInput'),
  height: $('heightInput'),
  ratio: $('ratioInput'),
  useImageRatio: $('useImageRatioBtn'),
  useImageResolution: $('useImageResolutionBtn'),
  scale: $('scaleInput'),
  restrictToImage: $('restrictToImageInput'),
  systemPrompt: $('systemPromptInput'),
  resetSystemPrompt: $('resetSystemPromptBtn'),
  estimate: $('estimateBtn'),
  localDraft: $('localDraftBtn'),
  status: $('statusText'),
  canvas: $('layoutCanvas'),
  canvasWrap: $('canvasWrap'),
  canvasMeta: $('canvasMeta'),
  addBox: $('addBoxBtn'),
  deleteBox: $('deleteBoxBtn'),
  jsonOutput: $('jsonOutput'),
  elementsList: $('elementsList'),
  boxCount: $('boxCount'),
  copyPrompt: $('copyPromptBtn'),
  exportPrompt: $('exportPromptBtn'),
  exportProject: $('exportProjectBtn'),
  importProject: $('importProjectBtn'),
  importProjectInput: $('importProjectInput')
};

const ctx = ui.canvas.getContext('2d');
const state = {
  provider: 'gemini',
  mode: 'standard',
  target: { width: 1024, height: 1024, aspectRatio: '1:1' },
  exportScale: 1000,
  image: null,
  imageRect: [0, 0, 1000, 1000],
  caption: null,
  boxes: [],
  selectedId: null,
  drag: null,
  drawQueued: false,
  render: { cssW: 800, cssH: 800, fullW: 800, fullH: 800, scale: 1, offsetX: 0, offsetY: 0 },
  requestSerial: 0,
  modelsByProvider: { gemini: [], openrouter: [] },
  manualModelsByProvider: { gemini: '', openrouter: '' }
};

const palette = ['#B7FF5A', '#81D4FF', '#FFCF70', '#FF6F91', '#D8B4FE', '#6EE7B7', '#FDE68A'];

init();

function init() {
  ui.systemPrompt.value = DEFAULT_SYSTEM_PROMPT;
  updateManualModelHint();
  syncTargetFromResolution();
  wireEvents();
  setStatus('Ready.', '');
  setCaption(makeEmptyCaption());
  resizeAndDraw();
}

function wireEvents() {
  ui.provider.addEventListener('change', () => {
    state.manualModelsByProvider[state.provider] = ui.manualModel.value.trim();
    state.provider = ui.provider.value;
    ui.model.innerHTML = '<option value="">Fetch models first</option>';
    ui.manualModel.value = state.manualModelsByProvider[state.provider] || '';
    updateManualModelHint();
    const models = state.modelsByProvider[state.provider] || [];
    if (models.length) fillModelSelect(models);
    setStatus(state.provider === 'gemini' ? 'Using Google AI Studio / Gemini.' : 'Using OpenRouter.', '');
  });
  ui.fetchModels.addEventListener('click', fetchModels);
  ui.manualModel.addEventListener('input', () => {
    state.manualModelsByProvider[ui.provider.value] = ui.manualModel.value.trim();
    updateManualModelHint();
  });
  ui.standardMode.addEventListener('click', () => setMode('standard'));
  ui.detailedMode.addEventListener('click', () => setMode('detailed'));
  ui.width.addEventListener('input', syncTargetFromResolution);
  ui.height.addEventListener('input', syncTargetFromResolution);
  ui.ratio.addEventListener('change', syncTargetFromRatio);
  ui.scale.addEventListener('input', () => {
    const newScale = getScale();
    rescaleBoxes(newScale);
    state.exportScale = newScale;
    updateImageRect();
    refreshOutput();
    drawCanvasOnly();
  });
  ui.restrictToImage.addEventListener('change', () => {
    if (ui.restrictToImage.checked) clampBoxesToImageRect();
    refreshOutput();
    drawCanvasOnly();
  });
  ui.useImageRatio.addEventListener('click', useImageRatio);
  ui.useImageResolution.addEventListener('click', useImageResolution);
  ui.resetSystemPrompt.addEventListener('click', () => { ui.systemPrompt.value = DEFAULT_SYSTEM_PROMPT; });
  ui.estimate.addEventListener('click', () => generateWithApi(false));
  ui.localDraft.addEventListener('click', () => generateWithApi(true));
  ui.addBox.addEventListener('click', addBox);
  ui.deleteBox.addEventListener('click', deleteSelectedBox);
  ui.copyPrompt.addEventListener('click', copyPrompt);
  ui.exportPrompt.addEventListener('click', exportPrompt);
  ui.exportProject.addEventListener('click', exportProject);
  ui.importProject.addEventListener('click', () => ui.importProjectInput.click());
  ui.importProjectInput.addEventListener('change', importProject);

  ui.dropZone.addEventListener('click', () => ui.fileInput.click());
  ui.dropZone.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') ui.fileInput.click();
  });
  ui.fileInput.addEventListener('change', (event) => {
    const file = event.target.files?.[0];
    if (file) loadImageFile(file);
  });
  for (const name of ['dragenter', 'dragover']) {
    ui.dropZone.addEventListener(name, (event) => {
      event.preventDefault();
      ui.dropZone.classList.add('dragover');
    });
  }
  for (const name of ['dragleave', 'drop']) {
    ui.dropZone.addEventListener(name, (event) => {
      event.preventDefault();
      ui.dropZone.classList.remove('dragover');
    });
  }
  ui.dropZone.addEventListener('drop', (event) => {
    const file = event.dataTransfer?.files?.[0];
    if (file) loadImageFile(file);
  });

  ui.canvas.addEventListener('pointerdown', canvasDown);
  window.addEventListener('pointermove', canvasMove);
  window.addEventListener('pointerup', canvasUp);
  window.addEventListener('pointercancel', canvasUp);
  ui.canvas.addEventListener('dblclick', canvasDoubleClick);
  window.addEventListener('resize', resizeAndDraw);
}

function setMode(mode) {
  state.mode = mode;
  ui.standardMode.classList.toggle('active', mode === 'standard');
  ui.detailedMode.classList.toggle('active', mode === 'detailed');
}

function getScale() {
  const n = Math.round(Number(ui.scale.value));
  if (!Number.isFinite(n) || n < 100) return 1000;
  return Math.min(10000, Math.max(100, n));
}

function syncTargetFromResolution() {
  const width = clamp(Math.round(Number(ui.width.value)) || 1024, 64, 8192);
  const height = clamp(Math.round(Number(ui.height.value)) || 1024, 64, 8192);
  ui.width.value = width;
  ui.height.value = height;
  state.target.width = width;
  state.target.height = height;
  state.target.aspectRatio = ratioString(width, height);
  ui.ratio.value = state.target.aspectRatio;
  state.exportScale = getScale();
  updateImageRect();
  refreshOutput();
  resizeAndDraw();
}

function syncTargetFromRatio() {
  const parsed = parseRatio(ui.ratio.value);
  if (!parsed) {
    ui.ratio.value = state.target.aspectRatio;
    return;
  }
  const width = clamp(Math.round(Number(ui.width.value)) || state.target.width || 1024, 64, 8192);
  const height = clamp(Math.round(width / parsed), 64, 8192);
  ui.width.value = width;
  ui.height.value = height;
  syncTargetFromResolution();
}

function parseRatio(value) {
  const raw = String(value || '').trim().toLowerCase().replace('x', ':');
  if (!raw) return null;
  if (raw.includes(':')) {
    const [a, b] = raw.split(':').map(Number);
    if (a > 0 && b > 0) return a / b;
  }
  if (raw.includes('/')) {
    const [a, b] = raw.split('/').map(Number);
    if (a > 0 && b > 0) return a / b;
  }
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return n;
  return null;
}

function ratioString(w, h) {
  const g = gcd(w, h);
  const rw = Math.round(w / g);
  const rh = Math.round(h / g);
  if (rw > 80 || rh > 80) return `${trimFloat(w / h)}:1`;
  return `${rw}:${rh}`;
}

function trimFloat(n) {
  return String(Math.round(n * 1000) / 1000).replace(/\.0+$/, '');
}

function gcd(a, b) {
  a = Math.abs(Math.round(a));
  b = Math.abs(Math.round(b));
  while (b) [a, b] = [b, a % b];
  return a || 1;
}

function useImageRatio() {
  if (!state.image) return setStatus('Upload an image first.', 'error');
  const w = Math.round(Number(ui.width.value)) || 1024;
  const h = Math.max(64, Math.round(w * state.image.height / state.image.width));
  ui.width.value = w;
  ui.height.value = h;
  syncTargetFromResolution();
  setStatus('Canvas ratio now matches the uploaded image.', 'ok');
}

function useImageResolution() {
  if (!state.image) return setStatus('Upload an image first.', 'error');
  ui.width.value = state.image.width;
  ui.height.value = state.image.height;
  syncTargetFromResolution();
  setStatus('Canvas resolution now matches the uploaded image.', 'ok');
}

function loadImageFile(file) {
  if (!/^image\/(png|jpeg|webp)$/i.test(file.type)) {
    setStatus('Unsupported image type. Use PNG, JPG, or WebP.', 'error');
    return;
  }
  const reader = new FileReader();
  reader.onload = () => {
    const dataUrl = String(reader.result || '');
    const img = new Image();
    img.onload = () => {
      const oldUrl = state.image?.objectUrl;
      if (oldUrl) URL.revokeObjectURL(oldUrl);
      state.image = {
        fileName: file.name,
        mime: file.type,
        size: file.size,
        width: img.naturalWidth,
        height: img.naturalHeight,
        dataUrl,
        img
      };
      ui.thumb.src = dataUrl;
      ui.imageName.textContent = file.name;
      ui.imageMeta.textContent = `${img.naturalWidth}x${img.naturalHeight} - ${formatBytes(file.size)}`;
      ui.dropEmpty.classList.add('hidden');
      ui.dropPreview.classList.remove('hidden');

      // Use the uploaded image resolution by default to avoid the 1:1 canvas bug and black-area boxes.
      ui.width.value = img.naturalWidth;
      ui.height.value = img.naturalHeight;
      state.boxes = [];
      state.selectedId = null;
      setCaption(makeEmptyCaption());
      syncTargetFromResolution();
      setStatus('Image loaded. Canvas now matches the image resolution, so bbox coordinates are estimated on the real image area.', 'ok');
    };
    img.onerror = () => setStatus('Could not read that image.', 'error');
    img.src = dataUrl;
  };
  reader.onerror = () => setStatus('Could not read the selected file.', 'error');
  reader.readAsDataURL(file);
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes / 1024 / 1024 * 10) / 10} MB`;
}

async function fetchModels() {
  const provider = ui.provider.value;
  const apiKey = ui.apiKey.value.trim();
  if (!apiKey && provider === 'gemini') return setStatus('Paste a Google AI Studio API key first.', 'error');
  ui.fetchModels.disabled = true;
  ui.modelStatus.textContent = 'Fetching...';
  setStatus('Fetching image-capable models...', '');
  try {
    const resp = await fetch('/api/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider, apiKey })
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Model fetch failed.');
    state.modelsByProvider[provider] = data.models || [];
    fillModelSelect(state.modelsByProvider[provider]);
    const count = state.modelsByProvider[provider].length;
    ui.modelStatus.textContent = `${count} models`;
    const manualNote = ui.manualModel.value.trim() ? ' Manual model ID is still active; clear it to use the dropdown.' : '';
    setStatus(`Fetched ${count} image-capable model${count === 1 ? '' : 's'}.${manualNote}`, 'ok');
  } catch (err) {
    ui.modelStatus.textContent = 'Fetch failed';
    setStatus(err.message || String(err), 'error');
  } finally {
    ui.fetchModels.disabled = false;
  }
}

function fillModelSelect(models) {
  ui.model.innerHTML = '';
  if (!models.length) {
    ui.model.innerHTML = '<option value="">No image-capable models found</option>';
    return;
  }
  for (const model of models) {
    const opt = document.createElement('option');
    opt.value = model.id;
    opt.textContent = model.display_name ? `${model.display_name} (${model.id})` : model.id;
    ui.model.appendChild(opt);
  }
  const preferred = models.find(m => /gemini-2\.5-flash|gemini-2\.0-flash|qwen|gpt-4o|claude-3\.5|claude-3\.7/i.test(m.id));
  if (preferred) ui.model.value = preferred.id;
}

function getActiveModelId() {
  return ui.manualModel.value.trim() || ui.model.value;
}

function updateManualModelHint() {
  const provider = ui.provider.value;
  const hasManual = Boolean(ui.manualModel.value.trim());
  if (provider === 'openrouter') {
    ui.manualModel.placeholder = 'openai/gpt-oss-120b:free';
    ui.manualModelHint.textContent = hasManual
      ? 'Manual OpenRouter model ID is active and overrides the fetched dropdown.'
      : 'Optional. Enter any OpenRouter model ID directly, or leave empty to use the fetched dropdown.';
    return;
  }
  ui.manualModel.placeholder = 'gemini-2.5-flash or models/gemini-2.5-flash';
  ui.manualModelHint.textContent = hasManual
    ? 'Manual Gemini model ID is active and overrides the fetched dropdown. The models/ prefix is accepted.'
    : 'Optional. Enter any Google AI Studio Gemini model ID directly, or leave empty to use the fetched dropdown.';
}

async function generateWithApi(localOnly = false) {
  syncTargetFromResolution();
  updateImageRect();
  const provider = localOnly ? 'local' : ui.provider.value;
  const payload = buildRequestPayload(provider);
  if (!localOnly) {
    if (!payload.apiKey) return setStatus('Paste an API key first.', 'error');
    if (!payload.model) return setStatus('Fetch/select a model, or enter a manual model ID first.', 'error');
  }
  const serial = ++state.requestSerial;
  ui.estimate.disabled = true;
  ui.localDraft.disabled = true;
  setStatus(localOnly ? 'Building a local canvas draft...' : 'Asking the vision model to estimate layout and write the Ideogram JSON...', '');
  try {
    const resp = await fetch('/api/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await resp.json();
    if (!resp.ok) throw new Error(data.error || 'Generation failed.');
    if (serial !== state.requestSerial) return;
    setCaption(normalizeCaption(data.caption));
    if (state.image && ui.restrictToImage.checked) clampBoxesToImageRect();
    refreshOutput();
    renderElementsList();
    drawCanvasOnly();
    setStatus(`Prompt generated with ${state.boxes.length} bbox element${state.boxes.length === 1 ? '' : 's'}.`, 'ok');
  } catch (err) {
    setStatus(err.message || String(err), 'error');
  } finally {
    if (serial === state.requestSerial) {
      ui.estimate.disabled = false;
      ui.localDraft.disabled = false;
    }
  }
}

function buildRequestPayload(provider) {
  return {
    provider,
    apiKey: provider === 'local' ? '' : ui.apiKey.value.trim(),
    model: provider === 'local' ? '' : getActiveModelId(),
    idea: ui.idea.value.trim(),
    mode: state.mode,
    styleFilter: ui.styleFilter.value,
    systemPrompt: ui.systemPrompt.value,
    exportScale: state.exportScale,
    target: { ...state.target },
    imageDataUrl: state.image?.dataUrl || '',
    imageRect: [...state.imageRect]
  };
}

function makeEmptyCaption() {
  return {
    high_level_description: '',
    style_description: {
      aesthetics: '',
      lighting: '',
      medium: ''
    },
    compositional_deconstruction: {
      background: '',
      elements: []
    }
  };
}

function setCaption(caption) {
  state.caption = normalizeCaption(caption || makeEmptyCaption());
  state.boxes = state.caption.compositional_deconstruction.elements.map((el, index) => ({
    id: crypto.randomUUID ? crypto.randomUUID() : `box-${Date.now()}-${index}`,
    type: el.type === 'text' ? 'text' : 'obj',
    text: el.text || '',
    desc: el.desc || '',
    bbox: normalizeBbox(el.bbox),
    color_palette: Array.isArray(el.color_palette) ? el.color_palette.slice(0, 5) : []
  }));
  if (!state.boxes.find(b => b.id === state.selectedId)) {
    state.selectedId = state.boxes[0]?.id || null;
  }
  refreshOutput();
  renderElementsList();
}

function normalizeCaption(caption) {
  const safe = caption && typeof caption === 'object' ? caption : makeEmptyCaption();
  const comp = safe.compositional_deconstruction || safe.composition || {};
  const elements = Array.isArray(comp.elements) ? comp.elements : [];
  return {
    high_level_description: String(safe.high_level_description || safe.description || ui.idea.value || '').trim(),
    style_description: safe.style_description || safe.style || {},
    compositional_deconstruction: {
      background: String(comp.background || safe.background || '').trim(),
      elements: elements.map((el, i) => normalizeElement(el, i)).filter(Boolean)
    }
  };
}

function normalizeElement(el, i = 0) {
  if (!el || typeof el !== 'object') return null;
  const type = String(el.type || '').toLowerCase().includes('text') || el.text ? 'text' : 'obj';
  const out = {
    type,
    bbox: normalizeBbox(el.bbox || el.box || el.bounding_box || el.bounds, i),
    desc: String(el.desc || el.description || '').trim()
  };
  if (type === 'text') out.text = String(el.text || el.content || '').trim();
  const cp = cleanPalette(el.color_palette || el.palette || el.colors, 5);
  if (cp.length) out.color_palette = cp;
  return out;
}

function normalizeBbox(input, i = 0) {
  const scale = state.exportScale || getScale();
  let arr;
  if (Array.isArray(input) && input.length >= 4) arr = input.slice(0, 4).map(Number);
  else if (input && typeof input === 'object') {
    if (input.y_min != null) arr = [input.y_min, input.x_min, input.y_max, input.x_max].map(Number);
    else if (input.top != null) arr = [input.top, input.left, input.bottom, input.right].map(Number);
    else if (input.x != null && input.w != null) arr = [input.y, input.x, Number(input.y) + Number(input.h), Number(input.x) + Number(input.w)].map(Number);
    else if (input.x != null && input.width != null) arr = [input.y, input.x, Number(input.y) + Number(input.height), Number(input.x) + Number(input.width)].map(Number);
  }
  if (!arr || arr.some(v => !Number.isFinite(v))) {
    const presets = [[120,120,840,880], [80,80,230,920], [690,100,930,900], [320,80,690,920]];
    arr = presets[i % presets.length].map(v => Math.round(v / 1000 * scale));
  }
  const maxAbs = Math.max(...arr.map(v => Math.abs(v)));
  if (maxAbs <= 1.05) arr = arr.map(v => v * scale);
  let [y0, x0, y1, x1] = arr.map(v => Math.round(v));
  if (y1 < y0) [y0, y1] = [y1, y0];
  if (x1 < x0) [x0, x1] = [x1, x0];
  y0 = clamp(y0, 0, scale);
  x0 = clamp(x0, 0, scale);
  y1 = clamp(y1, 0, scale);
  x1 = clamp(x1, 0, scale);
  if (y1 - y0 < 4) y1 = clamp(y0 + Math.round(scale * 0.05), 0, scale);
  if (x1 - x0 < 4) x1 = clamp(x0 + Math.round(scale * 0.05), 0, scale);
  return [y0, x0, y1, x1];
}

function cleanPalette(value, max) {
  const arr = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[ ,]+/) : [];
  const out = [];
  for (const item of arr) {
    const s = String(item || '').trim();
    if (/^#?[0-9a-fA-F]{6}$/.test(s)) {
      const hex = s.startsWith('#') ? s.toUpperCase() : `#${s.toUpperCase()}`;
      if (!out.includes(hex)) out.push(hex);
    }
    if (out.length >= max) break;
  }
  return out;
}

function refreshOutput() {
  const out = buildIdeogramPrompt();
  ui.jsonOutput.value = JSON.stringify(out, null, 2);
  ui.boxCount.textContent = `${state.boxes.length} box${state.boxes.length === 1 ? '' : 'es'}`;
  ui.canvasMeta.textContent = `${state.target.width}x${state.target.height} - ${state.target.aspectRatio} - bbox grid 0-${state.exportScale}`;
}

function buildIdeogramPrompt() {
  const caption = state.caption || makeEmptyCaption();
  const style = caption.style_description || {};
  const styleOut = {};
  if (style.aesthetics) styleOut.aesthetics = String(style.aesthetics);
  if (style.lighting) styleOut.lighting = String(style.lighting);
  if (style.photo && !style.art_style) styleOut.photo = String(style.photo);
  if (style.medium) styleOut.medium = String(style.medium);
  if (style.art_style && !style.photo) styleOut.art_style = String(style.art_style);
  const stylePalette = cleanPalette(style.color_palette || style.palette, 16);
  if (stylePalette.length) styleOut.color_palette = stylePalette;
  if (!Object.keys(styleOut).length) {
    styleOut.aesthetics = 'polished, coherent, professional, prompt-faithful';
    styleOut.lighting = 'balanced lighting with clear subject separation';
    styleOut.medium = 'high-quality digital image';
  }

  return {
    high_level_description: caption.high_level_description || ui.idea.value.trim() || 'A high-quality Ideogram 4 image.',
    style_description: styleOut,
    compositional_deconstruction: {
      background: caption.compositional_deconstruction.background || 'A coherent background that supports the main subject and composition.',
      elements: state.boxes.map((box) => {
        const el = {
          type: box.type === 'text' ? 'text' : 'obj',
          bbox: normalizeBbox(box.bbox),
        };
        if (box.type === 'text') el.text = box.text || 'TEXT';
        el.desc = box.desc || (box.type === 'text' ? 'Readable in-image text placed inside the bounding box.' : 'Important visual element placed inside the bounding box.');
        const cp = cleanPalette(box.color_palette, 5);
        if (cp.length) el.color_palette = cp;
        return el;
      })
    }
  };
}

function addBox() {
  const scale = state.exportScale;
  const safe = state.image && ui.restrictToImage.checked ? state.imageRect : [0, 0, scale, scale];
  const [t, l, b, r] = safe;
  const h = b - t;
  const w = r - l;
  const box = {
    id: crypto.randomUUID ? crypto.randomUUID() : `box-${Date.now()}`,
    type: 'obj',
    text: '',
    desc: 'New visual element, describe it clearly for Ideogram 4.',
    bbox: [
      Math.round(t + h * 0.25),
      Math.round(l + w * 0.25),
      Math.round(t + h * 0.75),
      Math.round(l + w * 0.75)
    ],
    color_palette: []
  };
  state.boxes.push(box);
  state.selectedId = box.id;
  refreshOutput();
  renderElementsList();
  drawCanvasOnly();
}

function deleteSelectedBox() {
  if (!state.selectedId) return;
  const idx = state.boxes.findIndex(b => b.id === state.selectedId);
  if (idx >= 0) state.boxes.splice(idx, 1);
  state.selectedId = state.boxes[Math.min(idx, state.boxes.length - 1)]?.id || null;
  refreshOutput();
  renderElementsList();
  drawCanvasOnly();
}

function renderElementsList() {
  ui.elementsList.innerHTML = '';
  state.boxes.forEach((box, index) => {
    const card = document.createElement('div');
    card.className = `element-card ${box.id === state.selectedId ? 'selected' : ''}`;
    card.addEventListener('click', (event) => {
      if (event.target.closest('input,textarea,select,button')) return;
      state.selectedId = box.id;
      renderElementsList();
      drawCanvasOnly();
    });

    const head = document.createElement('div');
    head.className = 'element-head';
    const title = document.createElement('div');
    title.className = 'element-title';
    title.textContent = `${index + 1}. ${box.type === 'text' ? 'Text' : 'Object'}`;
    const typeSelect = document.createElement('select');
    typeSelect.innerHTML = '<option value="obj">obj</option><option value="text">text</option>';
    typeSelect.value = box.type;
    typeSelect.addEventListener('change', () => {
      box.type = typeSelect.value;
      if (box.type === 'text' && !box.text) box.text = 'TEXT';
      refreshOutput();
      renderElementsList();
      drawCanvasOnly();
    });
    head.append(title, typeSelect);

    const grid = document.createElement('div');
    grid.className = 'element-grid';
    const labels = ['y_min', 'x_min', 'y_max', 'x_max'];
    labels.forEach((label, i) => {
      const wrap = document.createElement('label');
      const span = document.createElement('span');
      span.textContent = label;
      const input = document.createElement('input');
      input.type = 'number';
      input.step = '1';
      input.min = '0';
      input.max = String(state.exportScale);
      input.value = box.bbox[i];
      input.addEventListener('input', () => {
        box.bbox[i] = clamp(Math.round(Number(input.value)) || 0, 0, state.exportScale);
        box.bbox = normalizeBbox(box.bbox);
        if (state.image && ui.restrictToImage.checked) box.bbox = clampBboxToRect(box.bbox, state.imageRect);
        refreshOutput();
        drawCanvasOnly();
      });
      wrap.append(span, input);
      grid.appendChild(wrap);
    });

    const descLabel = document.createElement('label');
    descLabel.className = 'field';
    descLabel.style.marginBottom = '0';
    const descSpan = document.createElement('span');
    descSpan.textContent = box.type === 'text' ? 'Text desc' : 'Description';
    const desc = document.createElement('textarea');
    desc.value = box.desc;
    desc.addEventListener('input', () => { box.desc = desc.value; refreshOutput(); });
    descLabel.append(descSpan, desc);

    card.append(head);
    if (box.type === 'text') {
      const textLabel = document.createElement('label');
      textLabel.className = 'field';
      textLabel.style.marginBottom = '8px';
      const textSpan = document.createElement('span');
      textSpan.textContent = 'Literal text';
      const textInput = document.createElement('input');
      textInput.value = box.text || '';
      textInput.addEventListener('input', () => { box.text = textInput.value; refreshOutput(); drawCanvasOnly(); });
      textLabel.append(textSpan, textInput);
      card.append(textLabel);
    }
    card.append(grid, descLabel);
    ui.elementsList.appendChild(card);
  });
}

function resizeAndDraw() {
  const rect = ui.canvasWrap.getBoundingClientRect();
  const maxW = Math.max(260, rect.width);
  const maxH = Math.max(300, rect.height);
  const ratio = state.target.width / state.target.height;
  let cssW = maxW;
  let cssH = cssW / ratio;
  if (cssH > maxH) {
    cssH = maxH;
    cssW = cssH * ratio;
  }
  state.render.cssW = Math.max(1, cssW);
  state.render.cssH = Math.max(1, cssH);
  state.render.fullW = Math.max(1, maxW);
  state.render.fullH = Math.max(1, maxH);
  state.render.offsetX = (maxW - cssW) / 2;
  state.render.offsetY = (maxH - cssH) / 2;

  const dpr = window.devicePixelRatio || 1;
  ui.canvas.width = Math.round(maxW * dpr);
  ui.canvas.height = Math.round(maxH * dpr);
  ui.canvas.style.width = `${maxW}px`;
  ui.canvas.style.height = `${maxH}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawCanvas();
}

function drawCanvasOnly() {
  // Bbox-only edits must not re-measure the DOM. Re-measuring here made the
  // contain-fit image appear to zoom when the side panels changed height or
  // scrollbars appeared after adding/deleting element cards.
  drawCanvas();
}

function drawCanvas() {
  const fullW = Math.max(1, state.render.fullW || ui.canvas.clientWidth || state.render.cssW || 800);
  const fullH = Math.max(1, state.render.fullH || ui.canvas.clientHeight || state.render.cssH || 800);
  ctx.clearRect(0, 0, fullW, fullH);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, fullW, fullH);

  const { cssW, cssH, offsetX, offsetY } = state.render;
  ctx.save();
  ctx.translate(offsetX, offsetY);
  ctx.fillStyle = '#020202';
  roundRect(ctx, 0, 0, cssW, cssH, 8);
  ctx.fill();

  const imageRectCss = getImageRectCss();
  if (state.image?.img) {
    ctx.drawImage(state.image.img, imageRectCss.x, imageRectCss.y, imageRectCss.w, imageRectCss.h);
    if (imageRectCss.x > 0 || imageRectCss.y > 0) {
      ctx.strokeStyle = 'rgba(255,255,255,0.14)';
      ctx.lineWidth = 1;
      ctx.setLineDash([5, 5]);
      ctx.strokeRect(imageRectCss.x + 0.5, imageRectCss.y + 0.5, imageRectCss.w - 1, imageRectCss.h - 1);
      ctx.setLineDash([]);
    }
  } else {
    drawBlankCanvas(cssW, cssH);
  }

  drawBoxes(cssW, cssH);
  ctx.restore();
}

function drawBlankCanvas(w, h) {
  const grd = ctx.createLinearGradient(0, 0, w, h);
  grd.addColorStop(0, '#090b10');
  grd.addColorStop(1, '#000000');
  ctx.fillStyle = grd;
  ctx.fillRect(0, 0, w, h);
  ctx.strokeStyle = 'rgba(255,255,255,0.08)';
  ctx.lineWidth = 1;
  const thirdsX = [w / 3, 2 * w / 3];
  const thirdsY = [h / 3, 2 * h / 3];
  for (const x of thirdsX) line(x, 0, x, h);
  for (const y of thirdsY) line(0, y, w, y);
  ctx.fillStyle = 'rgba(255,255,255,0.38)';
  ctx.font = '13px ui-sans-serif, system-ui';
  ctx.textAlign = 'center';
  ctx.fillText('Blank canvas - estimate from text or upload an image', w / 2, h / 2);
}

function line(x0, y0, x1, y1) {
  ctx.beginPath();
  ctx.moveTo(x0, y0);
  ctx.lineTo(x1, y1);
  ctx.stroke();
}

function drawBoxes(cssW, cssH) {
  state.boxes.forEach((box, i) => {
    const rect = bboxToCss(box.bbox, cssW, cssH);
    const selected = box.id === state.selectedId;
    const color = selected ? '#FFFFFF' : palette[i % palette.length];
    ctx.save();
    ctx.strokeStyle = color;
    ctx.lineWidth = selected ? 2.4 : 1.6;
    ctx.shadowColor = 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = 4;
    ctx.strokeRect(rect.x, rect.y, rect.w, rect.h);
    ctx.shadowBlur = 0;
    ctx.fillStyle = selected ? 'rgba(255,255,255,0.12)' : 'rgba(183,255,90,0.055)';
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);

    const label = `${i + 1} ${box.type}${box.type === 'text' && box.text ? `: ${box.text.slice(0, 18)}` : ''}`;
    ctx.font = '12px ui-sans-serif, system-ui';
    const labelW = ctx.measureText(label).width + 14;
    ctx.fillStyle = selected ? '#FFFFFF' : color;
    roundRect(ctx, rect.x, Math.max(0, rect.y - 24), labelW, 20, 6);
    ctx.fill();
    ctx.fillStyle = selected ? '#000' : '#020304';
    ctx.fillText(label, rect.x + 7, Math.max(14, rect.y - 10));

    if (selected) drawHandles(rect);
    ctx.restore();
  });
}

function drawHandles(rect) {
  const pts = handlePoints(rect);
  ctx.fillStyle = '#FFFFFF';
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 1;
  for (const p of pts) {
    ctx.beginPath();
    ctx.rect(p.x - 4, p.y - 4, 8, 8);
    ctx.fill();
    ctx.stroke();
  }
}

function roundRect(c, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  c.beginPath();
  c.moveTo(x + rr, y);
  c.arcTo(x + w, y, x + w, y + h, rr);
  c.arcTo(x + w, y + h, x, y + h, rr);
  c.arcTo(x, y + h, x, y, rr);
  c.arcTo(x, y, x + w, y, rr);
  c.closePath();
}

function getImageRectVirtual() {
  const targetW = state.target.width;
  const targetH = state.target.height;
  if (!state.image) return { x: 0, y: 0, w: targetW, h: targetH };
  const imageRatio = state.image.width / state.image.height;
  const targetRatio = targetW / targetH;
  let w = targetW;
  let h = targetH;
  let x = 0;
  let y = 0;
  if (imageRatio > targetRatio) {
    w = targetW;
    h = targetW / imageRatio;
    y = (targetH - h) / 2;
  } else {
    h = targetH;
    w = targetH * imageRatio;
    x = (targetW - w) / 2;
  }
  return { x, y, w, h };
}

function getImageRectCss() {
  const vr = getImageRectVirtual();
  const sx = state.render.cssW / state.target.width;
  const sy = state.render.cssH / state.target.height;
  return { x: vr.x * sx, y: vr.y * sy, w: vr.w * sx, h: vr.h * sy };
}

function updateImageRect() {
  const scale = state.exportScale || getScale();
  if (!state.image) {
    state.imageRect = [0, 0, scale, scale];
    return;
  }
  const vr = getImageRectVirtual();
  state.imageRect = [
    Math.round(vr.y / state.target.height * scale),
    Math.round(vr.x / state.target.width * scale),
    Math.round((vr.y + vr.h) / state.target.height * scale),
    Math.round((vr.x + vr.w) / state.target.width * scale)
  ];
  if (ui.restrictToImage.checked) clampBoxesToImageRect();
}

function bboxToCss(bbox, cssW = state.render.cssW, cssH = state.render.cssH) {
  const scale = state.exportScale;
  const [y0, x0, y1, x1] = bbox;
  return {
    x: x0 / scale * cssW,
    y: y0 / scale * cssH,
    w: (x1 - x0) / scale * cssW,
    h: (y1 - y0) / scale * cssH
  };
}

function cssToBboxRect(rect) {
  const scale = state.exportScale;
  return [
    Math.round(rect.y / state.render.cssH * scale),
    Math.round(rect.x / state.render.cssW * scale),
    Math.round((rect.y + rect.h) / state.render.cssH * scale),
    Math.round((rect.x + rect.w) / state.render.cssW * scale)
  ];
}

function clientToCanvasCss(event, dragSnapshot = null) {
  const drag = dragSnapshot || null;
  const rect = drag?.canvasRect || ui.canvas.getBoundingClientRect();
  const render = drag?.render || state.render;
  const x = event.clientX - rect.left - render.offsetX;
  const y = event.clientY - rect.top - render.offsetY;
  return { x, y };
}

function freezeDomRect(rect) {
  return {
    left: rect.left,
    top: rect.top,
    width: rect.width,
    height: rect.height
  };
}

function canvasDown(event) {
  if (event.button != null && event.button !== 0) return;
  const p = clientToCanvasCss(event);
  const hit = hitTest(p);
  if (hit) {
    const canvasRect = freezeDomRect(ui.canvas.getBoundingClientRect());
    state.selectedId = hit.box.id;
    state.drag = {
      type: hit.type,
      handle: hit.handle,
      start: p,
      original: [...hit.box.bbox],
      render: { ...state.render },
      canvasRect,
      exportScale: state.exportScale,
      pointerId: event.pointerId
    };
    if (event.pointerId != null && ui.canvas.setPointerCapture) {
      try { ui.canvas.setPointerCapture(event.pointerId); } catch (_) {}
    }
    ui.canvas.classList.add('dragging');
    renderElementsList();
    drawCanvas();
    event.preventDefault();
    return;
  }
  state.selectedId = null;
  renderElementsList();
  drawCanvas();
}

function canvasMove(event) {
  if (!state.drag) return;
  const box = selectedBox();
  if (!box) return;
  const drag = state.drag;
  const p = clientToCanvasCss(event, drag);
  const scale = drag.exportScale || state.exportScale;
  const dx = (p.x - drag.start.x) / drag.render.cssW * scale;
  const dy = (p.y - drag.start.y) / drag.render.cssH * scale;
  let [y0, x0, y1, x1] = drag.original;
  if (drag.type === 'move') {
    const w = x1 - x0;
    const h = y1 - y0;
    x0 += dx; x1 = x0 + w;
    y0 += dy; y1 = y0 + h;
    const bounds = state.image && ui.restrictToImage.checked ? state.imageRect : [0, 0, scale, scale];
    box.bbox = clampMovingBboxToRect([y0, x0, y1, x1], bounds);
  } else if (drag.type === 'resize') {
    const handle = drag.handle;
    if (handle.includes('n')) y0 += dy;
    if (handle.includes('s')) y1 += dy;
    if (handle.includes('w')) x0 += dx;
    if (handle.includes('e')) x1 += dx;
    box.bbox = normalizeBbox([y0, x0, y1, x1]);
    if (state.image && ui.restrictToImage.checked) box.bbox = clampBboxToRect(box.bbox, state.imageRect);
  }
  refreshOutput();
  scheduleCanvasDraw();
  event.preventDefault();
}

function canvasUp(event) {
  if (!state.drag) return;
  if (state.drag.pointerId != null && event?.pointerId != null && event.pointerId !== state.drag.pointerId) return;
  if (state.drag.pointerId != null && ui.canvas.releasePointerCapture) {
    try { ui.canvas.releasePointerCapture(state.drag.pointerId); } catch (_) {}
  }
  state.drag = null;
  ui.canvas.classList.remove('dragging');
  renderElementsList();
  drawCanvas();
}

function scheduleCanvasDraw() {
  if (state.drawQueued) return;
  state.drawQueued = true;
  requestAnimationFrame(() => {
    state.drawQueued = false;
    drawCanvas();
  });
}

function canvasDoubleClick(event) {
  const p = clientToCanvasCss(event);
  if (p.x < 0 || p.y < 0 || p.x > state.render.cssW || p.y > state.render.cssH) return;
  const scale = state.exportScale;
  const cx = p.x / state.render.cssW * scale;
  const cy = p.y / state.render.cssH * scale;
  const size = Math.round(scale * 0.18);
  const box = {
    id: crypto.randomUUID ? crypto.randomUUID() : `box-${Date.now()}`,
    type: 'obj',
    text: '',
    desc: 'New visual element, describe it clearly for Ideogram 4.',
    bbox: normalizeBbox([cy - size / 2, cx - size / 2, cy + size / 2, cx + size / 2]),
    color_palette: []
  };
  if (state.image && ui.restrictToImage.checked) box.bbox = clampBboxToRect(box.bbox, state.imageRect);
  state.boxes.push(box);
  state.selectedId = box.id;
  refreshOutput();
  renderElementsList();
  drawCanvasOnly();
}

function hitTest(p) {
  for (let i = state.boxes.length - 1; i >= 0; i--) {
    const box = state.boxes[i];
    const rect = bboxToCss(box.bbox);
    if (box.id === state.selectedId) {
      const handle = hitHandle(p, rect);
      if (handle) return { box, type: 'resize', handle };
    }
    if (p.x >= rect.x && p.x <= rect.x + rect.w && p.y >= rect.y && p.y <= rect.y + rect.h) {
      return { box, type: 'move' };
    }
  }
  return null;
}

function hitHandle(p, rect) {
  const tol = 10;
  for (const h of handlePoints(rect)) {
    if (Math.abs(p.x - h.x) <= tol && Math.abs(p.y - h.y) <= tol) return h.name;
  }
  return null;
}

function handlePoints(rect) {
  const x0 = rect.x, x1 = rect.x + rect.w, y0 = rect.y, y1 = rect.y + rect.h;
  const xm = (x0 + x1) / 2, ym = (y0 + y1) / 2;
  return [
    { name: 'nw', x: x0, y: y0 }, { name: 'n', x: xm, y: y0 }, { name: 'ne', x: x1, y: y0 },
    { name: 'e', x: x1, y: ym }, { name: 'se', x: x1, y: y1 }, { name: 's', x: xm, y: y1 },
    { name: 'sw', x: x0, y: y1 }, { name: 'w', x: x0, y: ym }
  ];
}

function selectedBox() {
  return state.boxes.find(b => b.id === state.selectedId) || null;
}

function rescaleBoxes(newScale) {
  const oldScale = state.exportScale || 1000;
  if (oldScale === newScale) return;
  for (const box of state.boxes) {
    box.bbox = box.bbox.map(v => Math.round(v / oldScale * newScale));
  }
  state.exportScale = newScale;
}

function clampBoxesToImageRect() {
  if (!state.image) return;
  state.boxes.forEach(box => { box.bbox = clampBboxToRect(box.bbox, state.imageRect); });
}

function clampMovingBboxToRect(bbox, rect) {
  const [t, l, b, r] = rect;
  let [y0, x0, y1, x1] = bbox.map(v => Math.round(v));
  let w = x1 - x0;
  let h = y1 - y0;
  const maxW = Math.max(1, r - l);
  const maxH = Math.max(1, b - t);
  if (w > maxW) { x0 = l; x1 = r; }
  else {
    if (x0 < l) { x0 = l; x1 = x0 + w; }
    if (x1 > r) { x1 = r; x0 = x1 - w; }
  }
  if (h > maxH) { y0 = t; y1 = b; }
  else {
    if (y0 < t) { y0 = t; y1 = y0 + h; }
    if (y1 > b) { y1 = b; y0 = y1 - h; }
  }
  return normalizeBbox([y0, x0, y1, x1]);
}

function clampBboxToRect(bbox, rect) {
  const [t, l, b, r] = rect;
  let [y0, x0, y1, x1] = bbox;
  const minSize = Math.max(4, Math.round(state.exportScale * 0.012));
  y0 = clamp(y0, t, b);
  x0 = clamp(x0, l, r);
  y1 = clamp(y1, t, b);
  x1 = clamp(x1, l, r);
  if (y1 - y0 < minSize) {
    const center = clamp((y0 + y1) / 2, t + minSize / 2, b - minSize / 2);
    y0 = Math.round(center - minSize / 2);
    y1 = Math.round(center + minSize / 2);
  }
  if (x1 - x0 < minSize) {
    const center = clamp((x0 + x1) / 2, l + minSize / 2, r - minSize / 2);
    x0 = Math.round(center - minSize / 2);
    x1 = Math.round(center + minSize / 2);
  }
  return normalizeBbox([y0, x0, y1, x1]);
}

function copyPrompt() {
  navigator.clipboard.writeText(ui.jsonOutput.value)
    .then(() => setStatus('Copied Ideogram JSON prompt.', 'ok'))
    .catch(() => setStatus('Could not copy to clipboard.', 'error'));
}

function exportPrompt() {
  downloadJson('ideogram4-json-prompt.json', buildIdeogramPrompt());
}

function exportProject() {
  downloadJson('ideogram4-autoprompter-project.json', {
    app: 'ideogram4-autoprompter',
    version: '1.0.3',
    provider: ui.provider.value,
    model: getActiveModelId(),
    fetchedModel: ui.model.value,
    manualModel: ui.manualModel.value.trim(),
    mode: state.mode,
    styleFilter: ui.styleFilter.value,
    idea: ui.idea.value,
    target: { ...state.target },
    exportScale: state.exportScale,
    restrictToImage: ui.restrictToImage.checked,
    systemPrompt: ui.systemPrompt.value,
    image: state.image ? {
      fileName: state.image.fileName,
      mime: state.image.mime,
      width: state.image.width,
      height: state.image.height,
      dataUrl: state.image.dataUrl
    } : null,
    caption: buildIdeogramPrompt()
  });
}

async function importProject() {
  const file = ui.importProjectInput.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const project = JSON.parse(text);
    if (project.provider === 'gemini' || project.provider === 'openrouter') {
      ui.provider.value = project.provider;
      state.provider = project.provider;
      const models = state.modelsByProvider[state.provider] || [];
      ui.model.innerHTML = '<option value="">Fetch models first</option>';
      if (models.length) fillModelSelect(models);
    }
    const importedManualModel = String(project.manualModel || '').trim();
    const importedModel = String(project.fetchedModel || project.model || '').trim();
    ui.manualModel.value = importedManualModel;
    state.manualModelsByProvider[state.provider] = importedManualModel;
    if (importedModel) {
      const hasFetchedOption = Array.from(ui.model.options).some(opt => opt.value === importedModel);
      if (hasFetchedOption) ui.model.value = importedModel;
      else if (!importedManualModel) {
        ui.manualModel.value = importedModel;
        state.manualModelsByProvider[state.provider] = importedModel;
      }
    }
    updateManualModelHint();
    if (project.idea != null) ui.idea.value = project.idea;
    if (project.systemPrompt) ui.systemPrompt.value = project.systemPrompt;
    if (project.mode) setMode(project.mode);
    if (project.styleFilter) ui.styleFilter.value = project.styleFilter;
    if (project.target) {
      ui.width.value = project.target.width || 1024;
      ui.height.value = project.target.height || 1024;
    }
    if (project.exportScale) ui.scale.value = project.exportScale;
    ui.restrictToImage.checked = project.restrictToImage !== false;
    if (project.image?.dataUrl) {
      const img = new Image();
      img.onload = () => {
        state.image = { ...project.image, img, size: 0 };
        ui.thumb.src = project.image.dataUrl;
        ui.imageName.textContent = project.image.fileName || 'Imported image';
        ui.imageMeta.textContent = `${img.naturalWidth}x${img.naturalHeight}`;
        ui.dropEmpty.classList.add('hidden');
        ui.dropPreview.classList.remove('hidden');
        syncTargetFromResolution();
        setCaption(project.caption || makeEmptyCaption());
        setStatus('Project imported.', 'ok');
      };
      img.src = project.image.dataUrl;
    } else {
      state.image = null;
      ui.dropEmpty.classList.remove('hidden');
      ui.dropPreview.classList.add('hidden');
      syncTargetFromResolution();
      setCaption(project.caption || makeEmptyCaption());
      setStatus('Project imported.', 'ok');
    }
  } catch (err) {
    setStatus(`Import failed: ${err.message || err}`, 'error');
  } finally {
    ui.importProjectInput.value = '';
  }
}

function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function setStatus(message, kind = '') {
  ui.status.textContent = message;
  ui.status.className = `status ${kind}`;
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}
