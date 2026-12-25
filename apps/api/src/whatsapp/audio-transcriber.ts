import type { AudioSegment } from '@delivery360/shared';
import type { AudioFile } from './whatsapp.provider';

export interface Transcription {
  segments: AudioSegment[];
  /** Duração medida pelo serviço (é ela que é cobrada). */
  seconds: number;
}
/** Transforma o áudio em texto. `prompt` = nomes do cardápio para acertar as palavras. */
export type Transcriber = (file: AudioFile, prompt: string) => Promise<Transcription>;

const EXTENSIONS: Record<string, string> = { ogg: 'ogg', opus: 'ogg', webm: 'webm', mp4: 'm4a', 'x-m4a': 'm4a', m4a: 'm4a', aac: 'm4a', mpeg: 'mp3', mp3: 'mp3', wav: 'wav', 'x-wav': 'wav' };

interface GroqReply {
  text?: string;
  duration?: number;
  segments?: { text?: string; no_speech_prob?: number; avg_logprob?: number }[];
}

/** Groq (GROQ_API_KEY), modelo whisper-large-v3-turbo: a transcrição mais barata que atende português. */
export function groqTranscriber(apiKey: string, fetchImpl: typeof fetch = fetch): Transcriber {
  return async (file, prompt) => {
    const type = file.mimeType.split(';')[0].trim().toLowerCase();
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(file.data)], { type }), `audio.${EXTENSIONS[type.split('/')[1]] ?? 'ogg'}`);
    form.set('model', 'whisper-large-v3-turbo');
    form.set('language', 'pt');
    form.set('temperature', '0');
    form.set('response_format', 'verbose_json');
    form.set('prompt', prompt);
    const res = await fetchImpl('https://api.groq.com/openai/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form,
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`transcrição recusada (${res.status})`);
    const r = (await res.json()) as GroqReply;
    const segments = r.segments?.length ? r.segments : [{ text: r.text }];
    return {
      seconds: Number(r.duration) || 0,
      segments: segments.map((s) => ({ text: s.text ?? '', noSpeech: s.no_speech_prob ?? 0, confidence: s.avg_logprob ?? 0 })),
    };
  };
}
