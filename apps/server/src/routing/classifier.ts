import type { TaskKind } from '../types.js';

export interface Classification {
  task: TaskKind;
  confidence: number;
  scores: Record<TaskKind, number>;
  estimatedTokens: number;
  reason: string;
  latencyMs: number;
}

const CODE = [
  /(?:код|кодинг|программ|скрипт|сайт|веб|игр[ауы]|приложени|api|бэкенд|фронтенд|верстк|компонент|функци|класс|баг|ошибк[аи]|рефактор|тест|sql|html|css|javascript|typescript|python|react|node|canvas|json|git|docker)/i,
  /(?:code|coding|program|script|website|web app|game|frontend|backend|component|function|class|bug|error|refactor|test|implement|build|debug)/i,
  /```[\s\S]*?```/,
  /(?:^|\s)(?:const|let|var|function|import|export|class|def|return|git|npm|pnpm)\s/,
  /[a-zA-Z0-9_/-]+\.(?:ts|tsx|js|jsx|py|html|css|json|sql|go|rs|java)\b/i,
];

const REASONING = [
  /(?:почему|зачем|объясни|сравни|докажи|логик|рассужд|причин|следстви|архитектур|стратег|проанализируй|разбер|оцени)/i,
  /(?:reason|reasoning|why|explain|compare|prove|logic|analy[sz]e|architecture|strategy|trade-?off|step by step)/i,
];

const TRANSLATION = [
  /(?:переведи|перевод|перевести|на английск|на русск|на немецк|на французск|на испанск|на китайск)/i,
  /(?:translate|translation|into english|to english|into russian|to russian|from english)/i,
];

const CHAT = [
  /(?:привет|здравствуй|как дела|спасибо|расскажи|посоветуй|мнение|идея|напиши текст|письмо|пост)/i,
  /(?:hello|hi|thanks|tell me|advice|opinion|idea|write a message|draft)/i,
];

const LONG = [
  /(?:длинный текст|весь документ|whole document|long document|большой файл|large file|контракт|договор)/i,
];

const WEIGHTS: Record<TaskKind, number[]> = {
  code: [7, 6, 7, 3, 2],
  reasoning: [7, 7],
  translation: [8, 8],
  chat: [6, 6],
  long_context: [1],
};

export function classifyTask(input: string, historyChars = 0): Classification {
  const started = performance.now();
  const text = input.slice(0, 24_000);
  const estimatedTokens = Math.ceil((text.length + historyChars) / 4);
  const scores: Record<TaskKind, number> = {
    code: 0,
    chat: 1.5,
    reasoning: 0.8,
    long_context: 0,
    translation: 0,
  };

  const groups: Array<[TaskKind, RegExp[]]> = [
    ['code', CODE],
    ['reasoning', REASONING],
    ['translation', TRANSLATION],
    ['chat', CHAT],
  ];
  for (const [task, patterns] of groups) {
    patterns.forEach((pattern, index) => {
      if (pattern.test(text)) scores[task] += WEIGHTS[task][index] ?? 1;
    });
  }

  if (estimatedTokens > 18_000 || LONG.some((pattern) => pattern.test(text))) {
    scores.long_context = 9 + Math.min(3, Math.floor(estimatedTokens / 60_000));
  }

  const fences = (text.match(/```/g) ?? []).length;
  if (fences >= 2) scores.code += 5;

  const sorted = (Object.entries(scores) as Array<[TaskKind, number]>).sort((a, b) => b[1] - a[1]);
  const [task, top] = sorted[0]!;
  const second = sorted[1]?.[1] ?? 0;
  const margin = top - second;
  const confidence = Math.max(0.35, Math.min(0.98, 0.45 + top * 0.035 + margin * 0.045));
  const reason =
    task === 'code'
      ? 'найдены признаки кода или создания приложения'
      : task === 'translation'
        ? 'запрос на перевод'
        : task === 'reasoning'
          ? 'нужен пошаговый разбор'
          : task === 'long_context'
            ? 'большой объём контекста'
            : 'обычный разговор';

  return {
    task,
    confidence: Number(confidence.toFixed(2)),
    scores,
    estimatedTokens,
    reason,
    latencyMs: Number((performance.now() - started).toFixed(2)),
  };
}
