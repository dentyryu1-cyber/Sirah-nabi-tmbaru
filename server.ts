import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === 'production';

type VoiceProfileId = 'storybook_pria' | 'pendongeng_tegas' | 'narator_perempuan';

interface VoiceProfileConfig {
  voiceName: string;
  style: string;
}

const VOICE_PROFILES: Record<VoiceProfileId, VoiceProfileConfig> = {
  storybook_pria: {
    voiceName: 'Charon',
    style:
      'Warm, deep, expressive male Indonesian storybook narrator with gentle storytelling cadence, calm bedtime-story warmth, clear Indonesian pronunciation, and natural pauses',
  },
  pendongeng_tegas: {
    voiceName: 'Fenrir',
    style:
      'Resonant, dignified, engaging male Indonesian history storyteller, clear articulation, steady rhythm, and warm authority',
  },
  narator_perempuan: {
    voiceName: 'Kore',
    style:
      'Warm, gentle, clear female Indonesian storybook narrator with soothing and expressive storytelling tone',
  },
};

const ttsCache = new Map<string, string>();
const MAX_CACHE_ENTRIES = 50;

function getCachedAudio(key: string): string | undefined {
  const val = ttsCache.get(key);
  if (val) {
    ttsCache.delete(key);
    ttsCache.set(key, val);
  }
  return val;
}

function setCachedAudio(key: string, val: string): void {
  if (ttsCache.has(key)) {
    ttsCache.delete(key);
  } else if (ttsCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = ttsCache.keys().next().value;
    if (oldestKey !== undefined) {
      ttsCache.delete(oldestKey);
    }
  }
  ttsCache.set(key, val);
}

function getGenAIClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/tts/status', (_req, res) => {
    const apiKey = process.env.GEMINI_API_KEY;
    const available = Boolean(apiKey && apiKey !== 'MY_GEMINI_API_KEY');
    res.json({ available });
  });

  app.post('/api/tts', async (req, res) => {
    try {
      const rawText = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
      const rawProfile = typeof req.body?.voiceProfile === 'string' ? req.body.voiceProfile : 'storybook_pria';
      const voiceProfile: VoiceProfileId =
        rawProfile in VOICE_PROFILES ? (rawProfile as VoiceProfileId) : 'storybook_pria';

      if (!rawText) {
        res.status(400).json({ error: 'Teks narasi tidak boleh kosong.', code: 'EMPTY_TEXT' });
        return;
      }

      const text = rawText.slice(0, 4500);
      const cacheKey = `${voiceProfile}::${text}`;
      const cached = getCachedAudio(cacheKey);
      if (cached) {
        res.json({ audioBase64: cached, mimeType: 'audio/wav', cached: true });
        return;
      }

      const ai = getGenAIClient();
      if (!ai) {
        res.status(503).json({
          error: 'GEMINI_API_KEY belum tersedia di server. Gunakan mode Suara Perangkat untuk narasi offline.',
          code: 'MISSING_API_KEY',
        });
        return;
      }

      const profile = VOICE_PROFILES[voiceProfile];
      const response = await ai.models.generateContent({
        model: 'gemini-3.8-flash-lite-tts',
        contents: [
          {
            role: 'user',
            parts: [
              {
                text,
                speechMetadata: {
                  style: profile.style,
                },
              },
            ],
          },
        ],
        config: {
          responseModalities: ['AUDIO'],
          speechConfig: {
            voiceConfig: {
              prebuiltVoiceConfig: {
                voiceName: profile.voiceName,
              },
            },
          },
        },
      });

      const base64Audio = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
      if (!base64Audio) {
        res.status(502).json({
          error: 'Model suara tidak mengembalikan data audio.',
          code: 'EMPTY_AUDIO',
        });
        return;
      }

      setCachedAudio(cacheKey, base64Audio);
      res.json({ audioBase64: base64Audio, mimeType: 'audio/wav', cached: false });
    } catch (err: unknown) {
      const errorObj = err as { status?: number; message?: string };
      const status = typeof errorObj?.status === 'number' ? errorObj.status : 500;
      const message = errorObj?.message || 'Gagal menghasilkan suara narator.';

      if (status === 403 || status === 401) {
        res.status(403).json({
          error: 'API key tidak valid atau tidak memiliki izin untuk layanan suara. Periksa Settings > Secrets.',
          code: 'API_KEY_INVALID',
        });
        return;
      }
      if (status === 429) {
        res.status(429).json({
          error: 'Batas permintaan suara sementara tercapai. Silakan coba beberapa saat lagi atau gunakan Suara Perangkat.',
          code: 'RESOURCE_EXHAUSTED',
        });
        return;
      }
      res.status(status >= 400 && status < 600 ? status : 500).json({
        error: message,
        code: 'TTS_ERROR',
      });
    }
  });

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Sirah Nabi server running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
