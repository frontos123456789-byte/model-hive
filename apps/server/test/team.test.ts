import { describe, expect, it } from 'vitest';
import {
  cleanSectionHtml,
  fallbackPlan,
  mergeTeam,
  parsePlan,
  parseSectionPart,
  skeletonHtml,
} from '../src/code/team.js';

const agents = ['a1', 'a2', 'a3'];

describe('team plan', () => {
  it('parses a planner answer and assigns one section per agent', () => {
    const raw = JSON.stringify({
      name: 'Кофейня',
      lang: 'ru',
      font: 'serif',
      palette: { bg: '#111111', accent: 'not-a-color' },
      sections: [
        { id: 'Hero Block', title: 'Герой', task: 'Заголовок' },
        { id: 'menu', title: 'Меню', task: 'Карточки' },
        { id: 'menu', title: 'Контакты', task: 'Подвал' },
      ],
    });
    const plan = parsePlan(raw, 'кофейня', agents, 'Planner')!;
    expect(plan.sections.map((section) => section.agentBranchId)).toEqual(agents);
    expect(plan.sections.map((section) => section.id)).toEqual(['hero-block', 'menu', 'menu-3']);
    expect(plan.palette.bg).toBe('#111111');
    expect(plan.palette.accent).toMatch(/^#/);
    expect(plan.font).toBe('serif');
  });

  it('rejects plans with too few sections and falls back deterministically', () => {
    expect(parsePlan('{"sections":[{"id":"x"}]}', 'b', agents, 'P')).toBeNull();
    const plan = fallbackPlan('Сайт пекарни. Тёплый стиль.', ['a', 'b']);
    expect(plan.sections).toHaveLength(2);
    expect(plan.lang).toBe('ru');
    expect(plan.planner).toBe('fallback');
  });
});

describe('team sections and merge', () => {
  const section = (html: string, css = '', js = '') =>
    JSON.stringify({
      files: [
        { path: 'section.html', content: html },
        { path: 'section.css', content: css },
        { path: 'section.js', content: js },
      ],
    });

  it('strips page wrappers and scripts from section html', () => {
    expect(cleanSectionHtml('<html><body><h2>A</h2><script>alert(1)</script></body></html>')).toBe('<h2>A</h2>');
  });

  it('needs a complete html part', () => {
    expect(parseSectionPart(section('<h2>x</h2>').slice(0, 40))).toBeNull();
    expect(parseSectionPart(section('<h2>x</h2>', '#sec-a h2{}', ''))?.html).toBe('<h2>x</h2>');
  });

  it('merges parts into one page, isolating each section script', () => {
    const plan = fallbackPlan('site', agents);
    const [hero, main, finale] = plan.sections;
    const merged = mergeTeam(plan, {
      [hero!.id]: { html: '<h1>Hi</h1>', css: '#sec-hero h1{color:red}', js: 'console.log(1)' },
      [main!.id]: { html: '<p>Main</p>', css: '', js: 'this is not js(' },
      [finale!.id]: null,
    });
    const html = merged.files.find((file) => file.path === 'index.html')!.content;
    const css = merged.files.find((file) => file.path === 'styles.css')!.content;
    const js = merged.files.find((file) => file.path === 'app.js')!.content;
    expect(html).toContain('<section id="sec-hero"');
    expect(html).toContain('<h1>Hi</h1>');
    expect(html).toContain('<script src="app.js"></script>');
    expect(css).toContain(':root');
    expect(css).toContain('#sec-hero h1{color:red}');
    expect(js).toContain('console.log(1)');
    expect(js).not.toContain('this is not js(');
    expect(merged.problems.some((problem) => problem.includes('не прошёл синтаксис'))).toBe(true);
    expect(merged.problems.some((problem) => problem.includes('не был написан'))).toBe(true);
  });

  it('builds an empty skeleton for the live view', () => {
    const plan = fallbackPlan('site', agents);
    const html = skeletonHtml(plan, {}, false);
    expect(html).not.toContain('app.js');
    for (const entry of plan.sections) expect(html).toContain(`id="sec-${entry.id}"`);
  });
});
