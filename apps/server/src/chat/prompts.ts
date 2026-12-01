import type { ChatMessage, LlmMessage } from '../types.js';
import { AGENT_SYSTEM } from '../agent/prompts.js';

const MAX_CONTEXT_CHARS = 90_000;
const BASE_SYSTEM = `Ты — полезный ассистент внутри ModelHive, агрегатора бесплатных AI-моделей.
Отвечай на языке пользователя. Будь точным и конкретным. Если не знаешь — скажи честно.
Используй markdown, а код оформляй в fenced code blocks с указанием языка.`;

export function buildChatMessages(history: ChatMessage[], stylePrompt: string, personaPrompt = '', agent = false): LlmMessage[] {
  const persona = personaPrompt.trim().slice(0, 4_000);
  const style = stylePrompt.trim().slice(0, 4_000);
  const extra = [
    persona
      ? `Персона, выбранная для этого чата (следуй ей):\n<<<PERSONA\n${persona}\nPERSONA>>>`
      : '',
    style
      ? `Стиль общения, который выбрал пользователь (следуй ему):\n<<<STYLE\n${style}\nSTYLE>>>`
      : '',
  ]
    .filter(Boolean)
    .join('\n\n');
  const system = [BASE_SYSTEM, agent ? AGENT_SYSTEM : '', extra].filter(Boolean).join('\n\n');

  const usable = history.filter((message) => message.role === 'user' || message.role === 'assistant');
  const selected: LlmMessage[] = [];
  let chars = 0;
  for (const message of [...usable].reverse()) {
    if (message.role === 'assistant' && !message.content.trim()) continue;
    const next = chars + message.content.length;
    if (next > MAX_CONTEXT_CHARS && selected.length > 0) break;
    selected.push({ role: message.role, content: message.content });
    chars = next;
  }
  selected.reverse();
  return [{ role: 'system', content: system }, ...selected];
}
