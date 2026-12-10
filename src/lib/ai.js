import { S, save } from './store.js';
import { getCachedImage, setCachedImage, compressDataUrl } from './imageCache.js';

const MODEL = 'gemini-2.5-flash';
const IMAGE_MODELS = ['gemini-2.5-flash-image', 'gemini-2.0-flash-exp-image-generation'];
const IMAGEN_MODEL = 'imagen-3.0-generate-002';

const endpoint = (model, key, method = 'generateContent') =>
  `https://generativelanguage.googleapis.com/v1beta/models/${model}:${method}?key=${encodeURIComponent(key)}`;

async function gemini(prompt, json = true) {
  const key = S().settings.apiKey;
  if (!key) throw new Error('NO_KEY');
  const r = await fetch(endpoint(MODEL, key), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ parts: [{ text: prompt }] }],
      generationConfig: json ? { responseMimeType: 'application/json', temperature: 0.7 } : { temperature: 0.6 },
    }),
  });
  if (!r.ok) {
    const errText = await r.text().catch(() => '');
    throw new Error(`Gemini ${r.status}${errText ? `: ${errText.slice(0, 120)}` : ''}`);
  }
  const j = await r.json();
  const text = j.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') || '';
  return json ? JSON.parse(text) : text;
}

/** API 키 연결 및 유효성 테스트 */
export async function testApiKey(key) {
  const trimmed = String(key || '').trim();
  if (!trimmed) return { ok: false, message: 'API 키를 입력해 주세요.' };
  try {
    const r = await fetch(endpoint(MODEL, trimmed), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: 'Reply with OK' }] }],
        generationConfig: { maxOutputTokens: 8, temperature: 0 },
      }),
    });
    if (!r.ok) {
      const data = await r.json().catch(() => ({}));
      const msg = data?.error?.message || `HTTP ${r.status}`;
      return { ok: false, message: `인증 실패: ${msg}` };
    }
    return { ok: true, message: 'Google Gemini API 연결 성공! AI 예문·이미지 기능을 사용할 수 있습니다.' };
  } catch (e) {
    return { ok: false, message: `네트워크 오류: ${e.message}` };
  }
}

/** 단어 학습 자료: 예문(연어 포함) · 연어 · 어원 · 연상법 · 유의어 · 이미지 프롬프트 */
export async function wordInsight(w) {
  const cache = S().ai[w.word];
  const keyExists = hasKey();
  // 기존 캐시가 사전(dict) 폴백인데 이제 API 키가 등록되었다면 AI로 업그레이드
  if (cache && (cache.source === 'ai' || !keyExists)) {
    return cache;
  }
  let data;
  try {
    data = await gemini(`You are an expert English vocabulary coach for Korean learners.
Word: "${w.word}" (Korean meaning: ${w.meaning || 'unknown'}).
Return JSON with keys:
- "examples": 3 items {"en": natural native-like sentence using a common collocation of the word (CEFR B1-B2), "ko": Korean translation, "chunk": the collocation used}
- "collocations": 4 frequent corpus collocations (strings)
- "etymology": short Korean explanation of prefix/root/suffix if meaningful, else ""
- "mnemonic": a short vivid Korean keyword-method mnemonic (sound-alike + image)
- "synonyms": up to 3 synonyms with a brief Korean nuance difference, as strings
- "imagery": one sentence in Korean describing a vivid mental image of the meaning
- "imagePrompt": a concise English visual scene description (5-12 words, concrete objects/actions, no text or letters in the image) representing the meaning of "${w.word}"`);
    data.source = 'ai';
  } catch (e) {
    data = await dictFallback(w);
    data.error = e.message;
  }
  S().ai[w.word] = data;
  save();
  return data;
}

async function dictFallback(w) {
  const out = { examples: [], collocations: [], etymology: '', mnemonic: '', synonyms: [], imagery: '', imagePrompt: '', source: 'dict' };
  try {
    const r = await fetch('https://api.dictionaryapi.dev/api/v2/entries/en/' + encodeURIComponent(w.word));
    const j = await r.json();
    for (const e of j) {
      for (const p of e.phonetics || []) if (p.audio && !out.audio) out.audio = p.audio;
      for (const m of e.meanings || []) {
        for (const d of m.definitions || []) if (d.example && out.examples.length < 3) out.examples.push({ en: d.example, ko: '', chunk: '' });
        out.synonyms.push(...(m.synonyms || []).slice(0, 3 - out.synonyms.length));
      }
    }
  } catch { /* ignore */ }
  return out;
}

/** 출력 훈련: 학습자 문장 피드백 */
export async function feedback(word, sentence) {
  return gemini(`A Korean learner wrote a sentence using the English word "${word}".
Sentence: "${sentence}"
Return JSON: {"ok": boolean (word used correctly & natural), "corrected": improved natural version, "comment": 1-2 sentence feedback in Korean focusing on collocation/grammar/nuance}`);
}

/** Google Gemini / Imagen API를 이용한 단어 연상 이미지 생성 */
export async function generateAiImage(promptText, key = S().settings.apiKey) {
  if (!key) throw new Error('NO_KEY');
  const fullPrompt = `Create a clear, memorable educational illustration with NO text, NO letters, NO words inside the image. Scene: ${promptText}`;

  // 1) Gemini native image generation models
  let lastError = null;
  for (const model of IMAGE_MODELS) {
    try {
      const r = await fetch(endpoint(model, key), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: fullPrompt }] }],
          generationConfig: { responseModalities: ['TEXT', 'IMAGE'] },
        }),
      });
      if (!r.ok) {
        lastError = new Error(`${model} (${r.status})`);
        continue;
      }
      const j = await r.json();
      const parts = j.candidates?.[0]?.content?.parts || [];
      for (const p of parts) {
        const inline = p.inlineData || p.inline_data;
        if (inline?.data) {
          const mime = inline.mimeType || inline.mime_type || 'image/png';
          const compressed = await compressDataUrl(`data:${mime};base64,${inline.data}`);
          return { src: compressed, source: 'ai', credit: `Gemini (${model})` };
        }
      }
    } catch (e) {
      lastError = e;
    }
  }

  // 2) Imagen 3 fallback (Google API Credit / Billing)
  try {
    const r = await fetch(endpoint(IMAGEN_MODEL, key, 'predict'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        instances: [{ prompt: fullPrompt }],
        parameters: { sampleCount: 1, aspectRatio: '4:3' },
      }),
    });
    if (r.ok) {
      const j = await r.json();
      const b64 = j.predictions?.[0]?.bytesBase64Encoded;
      if (b64) {
        const compressed = await compressDataUrl(`data:image/png;base64,${b64}`);
        return { src: compressed, source: 'ai', credit: `Imagen (${IMAGEN_MODEL})` };
      }
    } else {
      lastError = new Error(`Imagen (${r.status})`);
    }
  } catch (e) {
    lastError = e;
  }

  throw lastError || new Error('AI 이미지 생성 실패');
}

/** Google Custom Search 또는 Wikimedia Commons를 이용한 단어 이미지 검색 */
export async function searchWordImage(word, promptHint = '') {
  const { apiKey, searchCx } = S().settings;
  const queries = [word, promptHint].filter(Boolean);

  // 1) Google Custom Search API (CX가 등록된 경우)
  if (apiKey && searchCx) {
    try {
      const q = promptHint ? `${word} ${promptHint.split(' ').slice(0, 3).join(' ')}` : word;
      const url = `https://www.googleapis.com/customsearch/v1?key=${encodeURIComponent(apiKey)}&cx=${encodeURIComponent(searchCx)}&q=${encodeURIComponent(q)}&searchType=image&num=3&safe=active`;
      const r = await fetch(url);
      if (r.ok) {
        const j = await r.json();
        const item = (j.items || []).find((it) => it.link);
        if (item?.link) {
          return { src: item.link, source: 'search', credit: 'Google Image Search' };
        }
      }
    } catch { /* fallback to Wikimedia */ }
  }

  // 2) Wikimedia Commons 무료 이미지 검색 (CORS 지원, API 키 불필요)
  for (const q of queries) {
    try {
      const url = `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(q)}&gsrlimit=6&prop=imageinfo&iiprop=url|mime&iiurlwidth=640&format=json&origin=*`;
      const r = await fetch(url);
      if (!r.ok) continue;
      const j = await r.json();
      const pages = Object.values(j.query?.pages || {});
      for (const p of pages) {
        const info = p.imageinfo?.[0];
        if (!info) continue;
        if (/^image\/(jpeg|png|webp)$/i.test(info.mime || '')) {
          return {
            src: info.thumburl || info.url,
            source: 'search',
            credit: 'Wikimedia Commons',
          };
        }
      }
    } catch { /* ignore */ }
  }
  return null;
}

/**
 * 단어 연상 이미지 조회 (캐시 → 설정된 모드에 따라 AI 생성 또는 이미지 검색)
 * @param {object} w 단어 객체 {word, meaning, ...}
 * @param {object} insight wordInsight 결과
 * @param {object} opts { forceRefresh?: boolean, modeOverride?: 'auto'|'generate'|'search' }
 */
export async function getWordImage(w, insight = null, opts = {}) {
  const mode = opts.modeOverride || S().settings.imageMode || 'auto';
  if (mode === 'off') return null;

  if (!opts.forceRefresh) {
    const cached = await getCachedImage(w.word);
    if (cached?.src) return cached;
  }

  const prompt = insight?.imagePrompt || `${w.word}${w.meaning ? ` (${w.meaning})` : ''}, vivid concrete visual concept`;
  let result = null;
  let aiError = '';

  if (mode === 'generate' || (mode === 'auto' && hasKey())) {
    try {
      result = await generateAiImage(prompt);
    } catch (e) {
      aiError = e.message;
      if (mode === 'generate') {
        return { error: aiError };
      }
    }
  }

  if (!result && (mode === 'search' || mode === 'auto')) {
    result = await searchWordImage(w.word, insight?.imagePrompt || '');
  }

  if (result?.src) {
    return await setCachedImage(w.word, { ...result, prompt });
  }
  return aiError ? { error: aiError } : null;
}

export const hasKey = () => !!S().settings.apiKey;
