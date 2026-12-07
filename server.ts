import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { GoogleGenAI, Type, ThinkingLevel } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '25mb' }));

  app.post('/api/parts-lookup/parse-media', async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error: 'No se encontró GEMINI_API_KEY en el servidor. Configura la clave en Settings > Secrets.',
        });
      }

      const { fileBase64, mimeType } = req.body as {
        fileBase64?: string;
        mimeType?: string;
      };

      if (!fileBase64 || !mimeType) {
        return res.status(400).json({
          error: 'Faltan datos del archivo (fileBase64 o mimeType).',
        });
      }

      const allowedPrefixes = ['image/', 'application/pdf'];
      if (!allowedPrefixes.some((p) => mimeType.startsWith(p))) {
        return res.status(400).json({
          error: `Tipo de archivo no soportado: ${mimeType}. Usa PDF o imagen.`,
        });
      }

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType,
                data: fileBase64,
              },
            },
            {
              text: 'Extrae todos los repuestos y sus precios de esta lista. Conserva la descripción completa (modelo, tipo de repuesto, calidad si figura), la marca si aparece explícitamente (opcional) y el precio tal como aparece escrito.',
            },
          ],
        },
        config: {
          systemInstruction:
            'Eres un extractor preciso de listas de precios de repuestos de telefonía celular y electrónica en Argentina. Devuelve cada ítem de la lista con su descripción original completa, su marca si figura explícitamente (por ejemplo Samsung, Motorola, Xiaomi, Apple; deja cadena vacía si no aplica), y el texto del precio exactamente como aparece (por ejemplo "$ 12.500", "15000", "1.234,50"). Ignora encabezados generales, teléfonos de contacto o publicidad sin precio. Si un producto no tiene precio claro, devuelve priceRaw como cadena vacía.',
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.LOW,
          },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              items: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    brand: {
                      type: Type.STRING,
                      description: 'Marca del repuesto o equipo si figura en la lista (opcional; vacío si no figura).',
                    },
                    description: {
                      type: Type.STRING,
                      description: 'Descripción original completa del repuesto.',
                    },
                    priceRaw: {
                      type: Type.STRING,
                      description: 'Precio tal como aparece en la lista (en ARS).',
                    },
                  },
                  required: ['description', 'priceRaw'],
                },
              },
            },
            required: ['items'],
          },
        },
      });

      const rawText = (response.text ?? '{"items":[]}').trim();
      let parsed: { items?: Array<{ brand?: string; description: string; priceRaw: string }> } = { items: [] };
      try {
        parsed = JSON.parse(rawText);
      } catch {
        parsed = { items: [] };
      }

      return res.json({
        items: Array.isArray(parsed.items) ? parsed.items : [],
      });
    } catch (error: unknown) {
      console.error('Error parsing media with Gemini:', error);
      const message = error instanceof Error ? error.message : 'Error interno procesando el archivo con IA';
      return res.status(500).json({ error: message });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
