import type { IncomingMessage, ServerResponse } from 'http';
import { GoogleGenAI } from '@google/genai';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function fetchLiveWebSnippets(query: string): Promise<string> {
  try {
    const cleanQ = query.trim().slice(0, 120);
    if (!cleanQ) return '';
    const parts: Array<string> = new Array();

    try {
  const newsUrl = 'https://' + 'https://google.com' + encodeURIComponent(cleanQ) + '&hl=en-IN&gl=IN&ceid=IN:en';


      const newsResp = await fetch(newsUrl);
      if (newsResp.ok) {
        const xml = await newsResp.text();
        const matches = Array.from(xml.matchAll(/<title>(.*?)<\/title>/g));
        const titles = matches
          .map((m) => String(m.at(1) || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim())
          .filter((t) => t && !t.includes('Google News'))
          .slice(0, 4);
        if (titles.length > 0) {
          parts.push('Latest News: ' + titles.join(' ; '));
        }
      }
    } catch {}

    try {
    const wikiUrl = 'https://' + 'en.wikipedia.org/w/api.php?action=query&list=search&srsearch=' + encodeURIComponent(cleanQ) + '&format=json&origin=*&srlimit=2';

      const wikiResp = await fetch(wikiUrl);
      if (wikiResp.ok) {
        const wData: any = await wikiResp.json();
        const hits = wData?.query?.search;
        if (Array.isArray(hits)) {
          for (const h of hits) {
            const cleanSnippet = String(h?.snippet || '').replace(/<[^>]+>/g, '').trim();
            if (cleanSnippet) parts.push(`${h.title}: ${cleanSnippet}`);
          }
        }
      }
    } catch {}

    return parts.join(' | ').slice(0, 1100);
  } catch {
    return '';
  }
}


export default async function handler(req: IncomingMessage & { body?: any }, res: ServerResponse) {
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.end();
    return;
  }

  try {
    const chunks: Array<Buffer> = new Array();
    for await (const chunk of req) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    }
    const raw = Buffer.concat(chunks).toString('utf8').trim();
    const body = raw ? JSON.parse(raw) : (req.body || {});
    const userMessage = String(body.userMessage || '').trim();
    const persona = body.persona === 'study' ? 'study' : 'friend';
    const deviceDate = String(body.deviceDate || new Date().toDateString());

    if (!userMessage && !body.imageDataUrl) {
      res.statusCode = 400;
      res.end(JSON.stringify({ ok: false, errorCode: 'EMPTY_INPUT', message: 'Message required' }));
      return;
    }

    const liveContext = userMessage && !body.imageDataUrl ? await fetchLiveWebSnippets(userMessage) : '';

    const systemInstruction = [
      `Current date: ${deviceDate}.`,
      'You are Zevraq, a super-intelligent, warm, fast AI assistant created by a Class 9 student from West Bengal, India.',
          'CRITICAL LANGUAGE & SPELLING RULE: The user may type with heavy spelling mistakes, typos, phonetic Banglish, Bengali, Hindi, Hinglish, or English (for example: "soiter" means sweater). Always understand the true intent behind broken spellings and reply naturally in the EXACT same language and style.',
          'DIRECT LINKS RULE: Whenever the user asks for shopping links (Flipkart, Amazon, Myntra, Meesho) or YouTube/Google links, ALWAYS output a markdown link like [Search on Flipkart](https://flipkart.com' + '/search?q=sweater) or [Search on Amazon](https://amazon.in' + '/s?k=sweater) or [Open YouTube](https://youtube.com' + '/results?search_query=sourav+joshi+vlogs) replacing spaces with +. NEVER leave empty ** and NEVER say you cannot give links.',


      liveContext ? `Live web context for accuracy: ${liveContext}` : '',
      persona === 'study'
        ? 'You are in Study Buddy mode: explain concepts clearly step-by-step with easy examples.'
        : 'You are in Friend mode: be warm, supportive, smart, and helpful like a best friend.',
    ]
      .filter(Boolean)
      .join(' ');

    const promptText =
      userMessage || 'Please examine this uploaded image carefully and explain what it shows in clear, helpful language.';

    let reply = '';
    const apiKey = (process.env.GEMINI_API_KEY || '').trim();

    if (apiKey) {
      const ai = new GoogleGenAI({ apiKey });
      const parts: Array<any> = new Array();

      if (body.imageDataUrl) {
        const m = String(body.imageDataUrl).match(/^data:(image\/[^;]+);base64,(.+)$/);
        if (m && m.at(1) && m.at(2)) {
          parts.push({ inlineData: { mimeType: m.at(1), data: m.at(2) } });
        }
      }
      parts.push({ text: promptText });

      const historyContents = Array.isArray(body.history)
        ? body.history
            .slice(-8)
            .filter((h: any) => h && typeof h.text === 'string' && h.text.trim())
            .map((h: any) => ({
              role: h.role === 'model' || h.role === 'assistant' ? 'model' : 'user',
              parts: new Array({ text: String(h.text).trim() }),
            }))
        : new Array();

      const models = new Array('gemini-3.5-flash-lite', 'gemini-3.8-flash');
      for (let attempt = 0; attempt < 2 && !reply; attempt++) {
        const modelName = models.at(attempt % models.length) || 'gemini-3.5-flash-lite';
        try {
          const response = await ai.models.generateContent({
            model: modelName,
            contents: historyContents.concat(new Array({ role: 'user', parts })),
            config: { systemInstruction },
          });
          if (response.text?.trim()) {
            reply = response.text.trim();
            break;
          }
        } catch (e: any) {
          console.error('TRY_ERR:', modelName, e?.message || e);
          if (attempt < 1) await sleep(800);
        }
      }
    }

    if (!reply) {
      try {
        const fallbackResp = await fetch('https://pollinations.ai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: new Array(
              { role: 'system', content: systemInstruction },
              { role: 'user', content: promptText },
            ),
            model: 'openai',
          }),
        });
        if (fallbackResp.ok) {
          const fallbackText = (await fallbackResp.text()).trim();
          if (fallbackText && !fallbackText.startsWith('<!DOCTYPE')) {
            reply = fallbackText;
          }
        }
      } catch (fe: any) {
        console.error('FALLBACK_ERR:', fe?.message || fe);
      }
    }

    if (!reply) {
      res.statusCode = 429;
      res.end(JSON.stringify({ ok: false, errorCode: 'RATE_LIMIT', message: 'Please try again in a moment.' }));
      return;
    }

    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, reply }));
  } catch (err: any) {
    console.error('REAL_GEMINI_ERR:', err?.message || err);
    res.statusCode = 502;
    res.end(JSON.stringify({ ok: false, errorCode: 'GEMINI_ERROR', message: String(err?.message || err) }));
  }
}


