import http from 'node:http';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const PORT = Number(process.env.PORT || 8787);
const MAX_BODY_BYTES = 30 * 1024 * 1024;
const GEMINI_ROOT = 'https://generativelanguage.googleapis.com/v1beta';
const OPENROUTER_ROOT = 'https://openrouter.ai/api/v1';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8'
};

function send(res, status, data, headers = {}) {
  const body = typeof data === 'string' || data instanceof Buffer ? data : JSON.stringify(data, null, 2);
  res.writeHead(status, {
    'Content-Type': typeof data === 'object' && !(data instanceof Buffer) ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers
  });
  res.end(body);
}

function sendJson(res, status, data) {
  send(res, status, data, { 'Content-Type': 'application/json; charset=utf-8' });
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(new Error('Request too large. Keep uploaded images below about 10MB.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8') || '{}';
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error('Invalid JSON request body.'));
      }
    });
    req.on('error', reject);
  });
}

function parseDataUrl(dataUrl = '') {
  if (!dataUrl) return null;
  const match = /^data:([^;,]+);base64,(.+)$/i.exec(dataUrl);
  if (!match) return null;
  return { mime: match[1], base64: match[2], dataUrl };
}

function cleanGeminiModelId(id = '') {
  return String(id).replace(/^models\//, '').trim();
}

function isLikelyGeminiVisionTextModel(model) {
  const name = String(model.name || '').toLowerCase();
  const id = name.split('/').pop() || name;
  const methods = model.supportedGenerationMethods || [];
  if (!methods.includes('generateContent')) return false;
  if (!id.includes('gemini')) return false;
  const excluded = [
    'embedding', 'embed', 'aqa', 'tts', 'speech', 'veo', 'imagen',
    'image-generation', 'flash-image', 'pro-image', 'live', 'native-audio'
  ];
  return !excluded.some(term => id.includes(term));
}

async function listGeminiModels(apiKey) {
  if (!apiKey) throw new Error('Missing Google AI Studio API key.');
  const url = `${GEMINI_ROOT}/models?key=${encodeURIComponent(apiKey)}`;
  const resp = await fetch(url, { headers: { 'Accept': 'application/json' } });
  if (!resp.ok) throw new Error(await apiError('Gemini API', resp));
  const data = await resp.json();
  return (data.models || [])
    .filter(isLikelyGeminiVisionTextModel)
    .map(m => ({
      id: cleanGeminiModelId(m.name),
      display_name: m.displayName || cleanGeminiModelId(m.name),
      input_token_limit: m.inputTokenLimit,
      output_token_limit: m.outputTokenLimit
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

function openRouterHeaders(apiKey) {
  const headers = {
    'Accept': 'application/json',
    'Content-Type': 'application/json',
    'HTTP-Referer': 'http://localhost:8787',
    'X-Title': 'Ideogram 4 Autoprompter App'
  };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

async function listOpenRouterModels(apiKey) {
  const resp = await fetch(`${OPENROUTER_ROOT}/models?input_modalities=image`, {
    headers: openRouterHeaders(apiKey)
  });
  if (!resp.ok) throw new Error(await apiError('OpenRouter API', resp));
  const data = await resp.json();
  return (data.data || [])
    .filter(m => {
      const arch = m.architecture || {};
      const input = arch.input_modalities || [];
      const modality = String(arch.modality || '').toLowerCase();
      return input.includes('image') || modality.includes('image');
    })
    .map(m => ({
      id: m.id,
      display_name: m.name || m.id,
      context_length: m.context_length,
      input_modalities: (m.architecture || {}).input_modalities || []
    }))
    .sort((a, b) => a.id.localeCompare(b.id));
}

async function apiError(prefix, resp) {
  const text = await resp.text();
  try {
    const json = JSON.parse(text);
    const err = json.error || json;
    const message = typeof err === 'string' ? err : (err.message || JSON.stringify(err));
    return `${prefix} ${resp.status}: ${message}`;
  } catch {
    return `${prefix} ${resp.status}: ${text.slice(0, 500)}`;
  }
}

function defaultIfEmpty(text, fallback) {
  return String(text || '').trim() || fallback;
}

function buildPromptingInstructions(payload) {
  const idea = defaultIfEmpty(payload.idea, 'Create a polished, production-quality image.');
  const mode = payload.mode === 'detailed' ? 'detailed' : 'standard';
  const styleFilter = defaultIfEmpty(payload.styleFilter, 'auto');
  const scale = normalizeScale(payload.exportScale);
  const target = payload.target || {};
  const width = Math.round(Number(target.width) || 1024);
  const height = Math.round(Number(target.height) || 1024);
  const ratio = defaultIfEmpty(target.aspectRatio, `${width}:${height}`);
  const imageRect = normalizeRect(payload.imageRect, scale);
  const imageText = payload.imageDataUrl
    ? `A reference image is attached. Use it to infer objects, text, relative size, and composition. The full image must be preserved; do not crop it. If there are black letterbox/pillarbox bands, treat them as non-image area. In the ${scale}-grid, the valid image content rectangle is [top=${imageRect[0]}, left=${imageRect[1]}, bottom=${imageRect[2]}, right=${imageRect[3]}]. Put all object/text bboxes inside or tightly intersecting that valid image rectangle unless the user explicitly asks for new content outside it.`
    : 'No reference image is attached. Create a clean layout from the text alone.';
  const densityText = mode === 'detailed'
    ? 'DETAILED MODE: produce a long, very specific Ideogram prompt. Decompose the scene aggressively. Use many bboxes: foreground objects, background anchors, product parts, typography lines, badges, props, lighting zones, and important negative-space guides. Prefer 8-20 elements when the scene supports it. Keep each box tight and meaningful.'
    : 'STANDARD MODE: produce a compact but high-quality Ideogram prompt with the main elements only. Prefer 3-8 elements and avoid unnecessary micro-boxes.';

  return [
    `USER IDEA: ${idea}`,
    `TARGET CANVAS: ${width}x${height}, aspect ratio ${ratio}.`,
    `BBOX COORDINATE SYSTEM: integers from 0 to ${scale}; origin is top-left; bbox array order MUST be [y_min, x_min, y_max, x_max].`,
    `STYLE FILTER: ${styleFilter}. If auto, infer the best style from the idea/reference.`,
    densityText,
    imageText,
    'Return only the JSON object, with no markdown and no comments.'
  ].join('\n\n');
}

function normalizeScale(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 1) return 1000;
  return Math.min(10000, Math.max(100, n));
}

function normalizeRect(value, scale = 1000) {
  if (!Array.isArray(value) || value.length !== 4) return [0, 0, scale, scale];
  const out = value.map(v => Math.round(Number(v)));
  if (out.some(v => !Number.isFinite(v))) return [0, 0, scale, scale];
  return [
    clamp(out[0], 0, scale),
    clamp(out[1], 0, scale),
    clamp(out[2], 0, scale),
    clamp(out[3], 0, scale)
  ];
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, n));
}

async function generateGemini(payload) {
  const apiKey = defaultIfEmpty(payload.apiKey, '');
  const model = cleanGeminiModelId(defaultIfEmpty(payload.model, ''));
  if (!apiKey) throw new Error('Missing Google AI Studio API key.');
  if (!model) throw new Error('Select or enter a Gemini model first.');

  const image = parseDataUrl(payload.imageDataUrl);
  const parts = [{ text: buildPromptingInstructions(payload) }];
  if (image) {
    parts.push({ inline_data: { mime_type: image.mime, data: image.base64 } });
  }
  const body = {
    systemInstruction: { parts: [{ text: payload.systemPrompt || defaultSystemPrompt() }] },
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: payload.mode === 'detailed' ? 0.68 : 0.55,
      topP: 0.95,
      maxOutputTokens: payload.mode === 'detailed' ? 8192 : 4096,
      responseMimeType: 'application/json'
    }
  };

  const url = `${GEMINI_ROOT}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
    body: JSON.stringify(body)
  });
  if (!resp.ok) throw new Error(await apiError('Gemini API', resp));
  const data = await resp.json();
  const candidates = data.candidates || [];
  if (!candidates.length) {
    const reason = data.promptFeedback?.blockReason || 'unknown reason';
    throw new Error(`Gemini returned no candidates (${reason}).`);
  }
  const text = (candidates[0].content?.parts || []).map(p => p.text || '').join('').trim();
  return normalizeCaption(extractJsonObject(text), payload);
}

async function generateOpenRouter(payload) {
  const apiKey = defaultIfEmpty(payload.apiKey, '');
  const model = defaultIfEmpty(payload.model, '');
  if (!apiKey) throw new Error('Missing OpenRouter API key.');
  if (!model) throw new Error('Select or enter an OpenRouter model first.');

  const userContent = [{ type: 'text', text: buildPromptingInstructions(payload) }];
  if (payload.imageDataUrl) {
    userContent.push({ type: 'image_url', image_url: { url: payload.imageDataUrl } });
  }

  const body = {
    model,
    messages: [
      { role: 'system', content: payload.systemPrompt || defaultSystemPrompt() },
      { role: 'user', content: userContent }
    ],
    temperature: payload.mode === 'detailed' ? 0.68 : 0.55,
    top_p: 0.95,
    max_tokens: payload.mode === 'detailed' ? 8192 : 4096
  };

  const resp = await fetch(`${OPENROUTER_ROOT}/chat/completions`, {
    method: 'POST',
    headers: openRouterHeaders(apiKey),
    body: JSON.stringify(body)
  });
  if (!resp.ok) throw new Error(await apiError('OpenRouter API', resp));
  const data = await resp.json();
  const choices = data.choices || [];
  if (!choices.length) throw new Error('OpenRouter returned no choices.');
  const content = choices[0].message?.content;
  const text = Array.isArray(content)
    ? content.map(part => part.text || part.content || '').join('')
    : String(content || '');
  return normalizeCaption(extractJsonObject(text), payload);
}

function defaultSystemPrompt() {
  return `You are an expert prompt engineer for Ideogram 4. Ideogram 4 is trained on structured JSON captions. Convert the user's idea and optional reference image into one valid Ideogram 4 JSON prompt. Output only JSON.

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
}

function extractJsonObject(text) {
  if (!text) throw new Error('The model returned an empty response.');
  let cleaned = String(text).trim();
  cleaned = cleaned.replace(/^```(?:json)?/i, '').replace(/```$/i, '').trim();
  try {
    return JSON.parse(cleaned);
  } catch {}

  const start = cleaned.indexOf('{');
  if (start < 0) throw new Error('No JSON object found in model response.');
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const candidate = cleaned.slice(start, i + 1);
        return JSON.parse(candidate);
      }
    }
  }
  throw new Error('Could not parse a balanced JSON object from the model response.');
}

function normalizeCaption(obj, payload = {}) {
  const scale = normalizeScale(payload.exportScale);
  const imageRect = payload.imageDataUrl ? normalizeRect(payload.imageRect, scale) : [0, 0, scale, scale];
  const clampToImage = Boolean(payload.imageDataUrl);

  const style = obj.style_description || obj.style || {};
  const comp = obj.compositional_deconstruction || obj.composition || obj.layout || {};
  const elements = Array.isArray(comp.elements) ? comp.elements : Array.isArray(obj.elements) ? obj.elements : [];

  const normalizedElements = elements
    .map((el, index) => normalizeElement(el, index, scale, clampToImage, imageRect))
    .filter(Boolean);

  if (!normalizedElements.length) {
    normalizedElements.push(...localHeuristicElements(payload, scale, imageRect));
  }

  const styleOut = {};
  if (style.aesthetics) styleOut.aesthetics = String(style.aesthetics).trim();
  if (style.lighting) styleOut.lighting = String(style.lighting).trim();
  if (style.photo && !style.art_style) styleOut.photo = String(style.photo).trim();
  if (style.medium) styleOut.medium = String(style.medium).trim();
  if (style.art_style && !style.photo) styleOut.art_style = String(style.art_style).trim();
  const palette = cleanPalette(style.color_palette || style.palette || style.colors, 16);
  if (palette.length) styleOut.color_palette = palette;
  if (!Object.keys(styleOut).length) {
    Object.assign(styleOut, {
      aesthetics: 'polished, coherent, professional, prompt-faithful',
      lighting: 'balanced cinematic lighting with clear subject separation',
      medium: 'high-quality digital image'
    });
  }

  return {
    high_level_description: String(obj.high_level_description || obj.description || payload.idea || 'A high-quality Ideogram 4 image.').trim(),
    style_description: styleOut,
    compositional_deconstruction: {
      background: String(comp.background || obj.background || 'A coherent background that supports the main subject and composition.').trim(),
      elements: normalizedElements
    }
  };
}

function normalizeElement(el, index, scale, clampToImage, imageRect) {
  if (!el || typeof el !== 'object') return null;
  const type = String(el.type || '').toLowerCase().includes('text') || el.text ? 'text' : 'obj';
  const bbox = normalizeBbox(el.bbox || el.box || el.bounding_box || el.bounds, scale, clampToImage, imageRect, index);
  const desc = String(el.desc || el.description || el.prompt || '').trim();
  const out = { type, bbox };
  if (type === 'text') {
    out.text = String(el.text || el.content || el.label || '').trim() || 'TEXT';
    out.desc = desc || 'Readable in-image text, carefully typeset and placed within the bounding box.';
  } else {
    out.desc = desc || `Visual element ${index + 1}, placed clearly inside its bounding box.`;
  }
  const palette = cleanPalette(el.color_palette || el.palette || el.colors, 5);
  if (palette.length) out.color_palette = palette;
  return out;
}

function normalizeBbox(bbox, scale, clampToImage, imageRect, index = 0) {
  let arr;
  if (Array.isArray(bbox) && bbox.length >= 4) {
    arr = bbox.slice(0, 4).map(Number);
  } else if (bbox && typeof bbox === 'object') {
    if (['y_min', 'x_min', 'y_max', 'x_max'].every(k => bbox[k] != null)) {
      arr = [bbox.y_min, bbox.x_min, bbox.y_max, bbox.x_max].map(Number);
    } else if (['top', 'left', 'bottom', 'right'].every(k => bbox[k] != null)) {
      arr = [bbox.top, bbox.left, bbox.bottom, bbox.right].map(Number);
    } else if (['x', 'y', 'w', 'h'].every(k => bbox[k] != null)) {
      arr = [bbox.y, bbox.x, Number(bbox.y) + Number(bbox.h), Number(bbox.x) + Number(bbox.w)].map(Number);
    } else if (['x', 'y', 'width', 'height'].every(k => bbox[k] != null)) {
      arr = [bbox.y, bbox.x, Number(bbox.y) + Number(bbox.height), Number(bbox.x) + Number(bbox.width)].map(Number);
    }
  }

  if (!arr || arr.some(v => !Number.isFinite(v))) {
    const defaults = [
      [100, 120, 820, 880],
      [80, 80, 240, 920],
      [620, 120, 900, 880],
      [300, 80, 700, 920]
    ];
    arr = defaults[index % defaults.length].map(v => v / 1000 * scale);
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

  if (clampToImage) {
    y0 = clamp(y0, imageRect[0], imageRect[2]);
    x0 = clamp(x0, imageRect[1], imageRect[3]);
    y1 = clamp(y1, imageRect[0], imageRect[2]);
    x1 = clamp(x1, imageRect[1], imageRect[3]);
  }

  if (y1 - y0 < Math.max(8, scale * 0.015)) y1 = clamp(y0 + Math.round(scale * 0.08), 0, scale);
  if (x1 - x0 < Math.max(8, scale * 0.015)) x1 = clamp(x0 + Math.round(scale * 0.08), 0, scale);
  return [y0, x0, y1, x1];
}

function cleanPalette(value, max) {
  const arr = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/[ ,]+/) : [];
  const out = [];
  for (const item of arr) {
    const s = String(item || '').trim();
    const m = /^#?[0-9a-fA-F]{6}$/.exec(s);
    if (m) {
      const hex = s.startsWith('#') ? s.toUpperCase() : `#${s.toUpperCase()}`;
      if (!out.includes(hex)) out.push(hex);
    }
    if (out.length >= max) break;
  }
  return out;
}

function localHeuristic(payload) {
  const scale = normalizeScale(payload.exportScale);
  const imageRect = payload.imageDataUrl ? normalizeRect(payload.imageRect, scale) : [0, 0, scale, scale];
  const elements = localHeuristicElements(payload, scale, imageRect);
  const styleFilter = defaultIfEmpty(payload.styleFilter, 'auto');
  const isPhoto = /photo|real|product|portrait|cinematic/i.test(`${payload.idea} ${styleFilter}`);
  return {
    high_level_description: defaultIfEmpty(payload.idea, 'A polished, high-quality generated image with clear composition.'),
    style_description: isPhoto
      ? {
          aesthetics: 'premium, realistic, refined, high-detail, coherent composition',
          lighting: 'controlled cinematic lighting with strong subject separation',
          photo: 'high-resolution editorial photograph with natural depth and clean detail',
          medium: 'photograph'
        }
      : {
          aesthetics: 'premium, refined, balanced, high-detail, coherent composition',
          lighting: 'dramatic yet readable lighting with clear focal hierarchy',
          medium: 'digital artwork',
          art_style: styleFilter === 'auto' ? 'modern polished concept art' : styleFilter
        },
    compositional_deconstruction: {
      background: 'Clean supporting environment with carefully controlled negative space, subtle depth, and visual hierarchy focused on the main subject.',
      elements
    }
  };
}

function localHeuristicElements(payload, scale, imageRect) {
  const mode = payload.mode === 'detailed' ? 'detailed' : 'standard';
  const [top, left, bottom, right] = imageRect;
  const w = right - left;
  const h = bottom - top;
  const box = (yt, xl, yb, xr) => [
    Math.round(top + h * yt),
    Math.round(left + w * xl),
    Math.round(top + h * yb),
    Math.round(left + w * xr)
  ];
  const idea = defaultIfEmpty(payload.idea, 'main subject');
  const elements = [
    { type: 'obj', bbox: box(0.12, 0.18, 0.82, 0.82), desc: `Main subject of the scene: ${idea}. Strong silhouette, clear focal point, high quality detail, placed centrally with balanced negative space.` },
    { type: 'obj', bbox: box(0.00, 0.00, 1.00, 1.00), desc: 'Full background environment supporting the subject, coherent with the requested style and perspective.' }
  ];
  const quoted = String(idea).match(/["“](.+?)["”]/);
  if (quoted) {
    elements.push({ type: 'text', text: quoted[1], bbox: box(0.08, 0.14, 0.22, 0.86), desc: 'Readable headline text, carefully typeset, high contrast, aligned to the composition.' });
  }
  if (mode === 'detailed') {
    elements.push(
      { type: 'obj', bbox: box(0.02, 0.08, 0.20, 0.92), desc: 'Top negative-space and atmosphere zone with subtle detail, designed to frame the composition without clutter.' },
      { type: 'obj', bbox: box(0.72, 0.06, 0.98, 0.94), desc: 'Foreground grounding elements with texture and depth cues, supporting perspective and scale.' },
      { type: 'obj', bbox: box(0.25, 0.05, 0.62, 0.28), desc: 'Left-side secondary supporting forms or props, lower contrast than the main subject.' },
      { type: 'obj', bbox: box(0.25, 0.72, 0.62, 0.95), desc: 'Right-side secondary supporting forms or props balancing the composition.' },
      { type: 'obj', bbox: box(0.38, 0.34, 0.68, 0.66), desc: 'High-detail focal detail area on the main subject with crisp texture, material definition, and strong prompt adherence.' }
    );
  }
  return elements.map(el => normalizeElement(el, elements.indexOf(el), scale, false, imageRect));
}

async function serveStatic(req, res) {
  let urlPath = decodeURIComponent(new URL(req.url, `http://${req.headers.host}`).pathname);
  if (urlPath === '/') urlPath = '/index.html';
  const safePath = path.normalize(urlPath).replace(/^([.][.][/\\])+/, '');
  const filePath = path.join(PUBLIC_DIR, safePath);
  if (!filePath.startsWith(PUBLIC_DIR)) return send(res, 403, 'Forbidden');
  try {
    const data = await fs.readFile(filePath);
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    res.end(data);
  } catch {
    send(res, 404, 'Not found');
  }
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.method === 'POST' && url.pathname === '/api/models') {
      const body = await readJson(req);
      const provider = body.provider === 'openrouter' ? 'openrouter' : 'gemini';
      const models = provider === 'openrouter'
        ? await listOpenRouterModels(String(body.apiKey || '').trim())
        : await listGeminiModels(String(body.apiKey || '').trim());
      return sendJson(res, 200, { models });
    }
    if (req.method === 'POST' && url.pathname === '/api/generate') {
      const body = await readJson(req);
      const provider = body.provider || 'gemini';
      const caption = provider === 'openrouter'
        ? await generateOpenRouter(body)
        : provider === 'local'
          ? localHeuristic(body)
          : await generateGemini(body);
      return sendJson(res, 200, { caption });
    }
    if (req.method === 'GET') return serveStatic(req, res);
    send(res, 405, 'Method not allowed');
  } catch (err) {
    sendJson(res, 400, { error: err.message || String(err) });
  }
});

server.listen(PORT, () => {
  console.log(`Ideogram 4 Autoprompter running at http://localhost:${PORT}`);
});
