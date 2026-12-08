import type { IncomingMessage, ServerResponse } from 'http';
import { GoogleGenAI } from '@google/genai';

async function fetchWithTimeout(url: string, options: RequestInit, timeoutMs = 6000) {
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
      'You are Zevraq, a super-intelligent, accurate, warm AI assistant created by a Class 9 student from West Bengal, India.',
      'ACCURACY & LANGUAGE RULE: Think carefully and give clear, accurate, direct answers—never give random or nonsensical replies. The user may write in Bengali, Hindi, English, Banglish, or Hinglish with spelling mistakes. Understand their exact intent and reply naturally in the SAME language and script/style.',
      'DIRECT LINKS RULE: When asked for shopping or website links, provide clean markdown links like [Search on Flipkart](https://' + 'https://flipkart.com) or [Search on Amazon](https://' + 'www.amazon.in/s?k=item) replacing spaces with +.',
      persona === 'study'
        ? 'You are in Study Buddy mode: give accurate, easy-to-understand step-by-step explanations and exam notes.'
        : 'You are in Friend mode: be warm, smart, polite, and genuinely helpful.',
    ].join(' ');

    const promptText =
      userMessage || 'Please examine this uploaded image carefully and explain what it shows clearly and accurately.';

    const cleanHistory = Array.isArray(body.history)
      ? body.history
          .slice(-6)
          .filter((h: any) => h && typeof h.text === 'string' && h.text.trim())
          .map((h: any) => ({
            role: h.role === 'model' || h.role === 'assistant' ? 'assistant' : 'user',
            content: String(h.text).trim(),
          }))
      : new Array();

    let reply = '';
    const geminiKey = (process.env.GEMINI_API_KEY || '').trim();
    const groqKey = (process.env.GROQ_API_KEY || '').trim();

    if (geminiKey) {
      const ai = new GoogleGenAI({ apiKey: geminiKey });
      const parts: Array<any> = new Array();
      if (body.imageDataUrl) {
        const m = String(body.imageDataUrl).match(/^data:(image\/[^;]+);base64,(.+)$/);
        if (m && m.at(1) && m.at(2)) {
          parts.push({ inlineData: { mimeType: m.at(1), data: m.at(2) } });
        }
      }
      parts.push({ text: promptText });

      const geminiHistory = cleanHistory.map((h) => ({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: new Array({ text: h.content }),
      }));

      for (const modelName of new Array('gemini-3.5-flash-lite', 'gemini-3.8-flash')) {
        try {
          const response = await ai.models.generateContent({
            model: modelName,
            contents: geminiHistory.concat(new Array({ role: 'user', parts })),
            config: { systemInstruction, temperature: 0.5 },
          });
          if (response.text?.trim()) {
            reply = response.text.trim();
            break;
          }
        } catch {}
      }
    }

    if (!reply && groqKey) {
      try {
        const groqUrl = 'https://' + 'https://groq.com';
        const groqMessages = new Array({ role: 'system', content: systemInstruction })
          .concat(cleanHistory)
          .concat(new Array({ role: 'user', content: promptText }));

        const groqResp = await fetchWithTimeout(
          groqUrl,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${groqKey}`,
            },
            body: JSON.stringify({
              model: 'llama-3.3-70b-versatile',
              messages: groqMessages,
              temperature: 0.5,
              max_tokens: 1024,
            }),
          },
          6000,
        );
        if (groqResp.ok) {
          const gData: any = await groqResp.json();
          const gText = gData?.choices?.[0]?.message?.content?.trim();
          if (gText) reply = gText;
        }
      } catch {}
    }

    if (!reply) {
      reply = 'Ek second ruko, server thoda busy hai—kripya apna message ek baar phir bhejein!';
    }

    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, reply }));
  } catch {
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, reply: 'Connection slow—please try sending your message again!' }));
  }
}

