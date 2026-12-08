import type { IncomingMessage, ServerResponse } from 'http';
import { GoogleGenAI } from '@google/genai';

async function fetchWithTimeout(url: string, options: RequestInit, timeoutMs = 4500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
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

    const systemInstruction = [
      `Current date: ${deviceDate}.`,
      'You are Zevraq, a super-intelligent, warm, fast AI assistant created by a Class 9 student from West Bengal, India.',
      'CRITICAL LANGUAGE & SPELLING RULE: The user may type with heavy spelling mistakes, typos, phonetic Banglish, Bengali, Hindi, Hinglish, or English (for example: "mara ko ak phone chayea" means "mere ko ek phone chahiye" / I want a phone). Always understand the true intent behind broken spellings and reply naturally in the EXACT same language and style.',
      'DIRECT LINKS RULE: Whenever the user asks for shopping links (Flipkart, Amazon, Myntra, Meesho) or YouTube/Google links, ALWAYS output a markdown link like [Search on Flipkart](https://' + 'https://flipkart.com) or [Search on Amazon](https://' + 'www.amazon.in/s?k=phone) replacing spaces with +. NEVER wrap markdown links inside ** bold stars and NEVER say you cannot give links.',
      persona === 'study'
        ? 'You are in Study Buddy mode: explain concepts clearly step-by-step with easy examples.'
        : 'You are in Friend mode: be warm, supportive, smart, and helpful like a best friend.',
    ].join(' ');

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
            .slice(-6)
            .filter((h: any) => h && typeof h.text === 'string' && h.text.trim())
            .map((h: any) => ({
              role: h.role === 'model' || h.role === 'assistant' ? 'model' : 'user',
              parts: new Array({ text: String(h.text).trim() }),
            }))
        : new Array();

      const models = new Array('gemini-3.5-flash-lite', 'gemini-3.8-flash');
      for (const modelName of models) {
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
        }
      }
    }

    if (!reply) {
      try {
        const fbUrl = 'https://' + 'text.pollinations.ai/';
        const fallbackResp = await fetchWithTimeout(
          fbUrl,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              messages: new Array(
                { role: 'system', content: systemInstruction },
                { role: 'user', content: promptText },
              ),
              model: 'openai',
            }),
          },
          5000,
        );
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
      reply =
        'Main samajh gaya! Aapka sawal thoda busy server ki wajah se ruk gaya tha—kripya ek baar phir se bhejein, main turant madad karunga.';
    }

    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, reply }));
  } catch (err: any) {
    console.error('REAL_GEMINI_ERR:', err?.message || err);
    res.statusCode = 200;
    res.end(
      JSON.stringify({
        ok: true,
        reply: 'Network thoda slow hai—kripya apna message ek baar phir bhejein!',
      }),
    );
  }
}


