import type { Candidate } from './select.js';

export const PLAN_MARKER = 'ORCHESTRA_PLAN';
export const CRITIC_MARKER = 'ORCHESTRA_CRITIC';
export const MERGE_MARKER = 'ORCHESTRA_MERGE';
export const WORKER_MARKER = 'ORCHESTRA_WORKER';

export function plannerSystem(candidates: Candidate[], context: 'chat' | 'code'): string {
  const lines = candidates.map((candidate) => {
    const profile = candidate.profile;
    return `- model:${candidate.model.id} ${candidate.model.label} health:${candidate.live.health} tools:${candidate.model.tools ? 'yes' : 'no'} reasoning:${profile.reasoning} code:${profile.code} speed:${profile.speed} russian:${profile.russian} toolReliability:${profile.toolReliability}`;
  });
  return `${PLAN_MARKER}
context:${context}
Ты оркестратор ModelHive. Сам реши, как ответить. Никакого обязательного числа моделей.
Варианты strategy:
- direct — один быстрый ответ, один шаг kind answer, needsTools false
- agent — один работник с инструментами, kind research или code, needsTools true
- team — несколько работников. Число выбираешь по сложности, не больше 6. Одинаковый parallelGroup значит «делать одновременно».
Дальше можно добавить один шаг critique и один шаг merge.
modelId бери только из списка. Если модель не важна, поставь null.
Верни только JSON:
{"strategy":"direct|agent|team","reason":"одно предложение","steps":[{"id":"s1","title":"коротко","kind":"answer|research|code|critique|merge","modelId":null,"parallelGroup":null,"brief":"что сделать","needsTools":false}]}
Модели:
${lines.join('\n')}`;
}

export function workerSystem(needsTools: boolean): string {
  return `${WORKER_MARKER}
${needsTools ? 'needs-tools' : 'no-tools'}
Ты один из работников. Сделай только свою часть. Пиши по-русски, коротко и по делу. Не повторяй задание.`;
}

export function criticSystem(): string {
  return `${CRITIC_MARKER}
Проверь черновики работников. Верни только JSON: {"ok":true|false,"summary":"что поправить или почему уже хорошо"}`;
}

export function mergeSystem(): string {
  return `${MERGE_MARKER}
Собери из черновиков один ответ пользователю. Пиши по-русски. Не упоминай, что ты оркестратор. Если была проверка и она нашла дыру — учти её.`;
}
