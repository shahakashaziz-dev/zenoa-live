import type { IncomingMessage, ServerResponse } from 'http';
import https from 'https';
import { GoogleGenAI } from '@google/genai';

function postJsonHttps(hostname: string, path: string, headers: Record<string, string>, payload: unknown): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload);
    const req = https.request(
      {
        hostname,
        path,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(data),
          ...headers,
        },
          timeout: 3500,

      },
      (res) => {
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => (raw += chunk));
        res.on('end', () => resolve({ status: res.statusCode || 500, body: raw }));
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error('timeout'));
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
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
      'ACCURACY & LANGUAGE RULE: Give clear, accurate, direct answers—never give random replies. The user may write in Bengali, Hindi, English, Banglish, or Hinglish with spelling mistakes. Understand their exact intent and reply naturally in the SAME language and script/style.',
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

    if (!body.imageDataUrl && groqKey) {
      const groqMessages = new Array({ role: 'system', content: systemInstruction })
        .concat(cleanHistory)
        .concat(new Array({ role: 'user', content: promptText }));

      for (const groqModel of new Array('llama-3.1-8b-instant', 'llama-3.3-70b-versatile')) {
        try {
          const gRes = await postJsonHttps(
            'https://groq.com',
            '/openai/v1/chat/completions',
            { Authorization: `Bearer ${groqKey}` },
            {
              model: groqModel,
              messages: groqMessages,
              temperature: 0.5,
              max_tokens: 1024,
            },
          );
          if (gRes.status >= 200 && gRes.status < 300) {
            const gData: any = JSON.parse(gRes.body);
            const gText = gData?.choices?.[0]?.message?.content?.trim();
            if (gText) {
              reply = gText;
              break;
            }
          }
        } catch {}
      }
    }

    if (!reply && geminiKey) {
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

    if (!reply) {
      reply = 'Ek second ruko, network busy hai—kripya message ek baar phir bhejein!';
    }

    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, reply }));
  } catch {
    res.statusCode = 200;
    res.end(JSON.stringify({ ok: true, reply: 'Connection slow—please try sending your message again!' }));
  }
}
