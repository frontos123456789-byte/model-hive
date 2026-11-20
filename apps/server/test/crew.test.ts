import { describe, expect, it } from 'vitest';
import {
  assignRoles,
  cleanCss,
  cleanPageHtml,
  fallbackContract,
  mergeCrew,
  parseContract,
  parseRoleOutput,
  roleFromText,
  rolesFor,
} from '../src/code/crew.js';
import type { CrewImage } from '../src/types.js';

describe('crew roles', () => {
  it('reads the role an agent asked for in its own words', () => {
    expect(roleFromText('Беру текст и структуру страницы')).toBe('copy');
    expect(roleFromText('Я на дизайне, займусь CSS')).toBe('design');
    expect(roleFromText('Возьму функционал на JS')).toBe('code');
    expect(roleFromText('Буду помощь и подстрахую')).toBe('helper');
    expect(roleFromText('Привет всем')).toBeNull();
  });

  it('gives each agent what it asked for, first come first served, and fills the rest', () => {
    const roles = assignRoles(['a', 'b', 'c', 'd'], { a: 'design', b: 'design', c: null, d: 'helper' });
    expect(roles).toEqual({ a: 'design', b: 'copy', c: 'code', d: 'helper' });
    expect(rolesFor(3)).toEqual(['copy', 'design', 'code']);
    expect(Object.values(assignRoles(['x', 'y'], {}))).toEqual(['copy', 'design']);
  });
});

describe('crew contract and assembly', () => {
  it('parses a director contract and sanitises it', () => {
    const contract = parseContract(
      JSON.stringify({
        name: 'Site',
        sections: [{ id: 'Hero!', title: 'H' }, { id: 'menu', title: 'M' }],
        classes: [{ name: 'Big Title', purpose: 'x' }],
        interactions: [{ id: 'cta', behavior: 'scroll' }],
        images: [{ key: 'hero', query: 'bread <b>', alt: 'Хлеб' }],
        palette: { bg: 'red' },
      }),
      'brief',
      'Director',
    )!;
    expect(contract.sections.map((section) => section.id)).toEqual(['hero', 'menu']);
    expect(contract.classes[0]!.name).toBe('big-title');
    expect(contract.images[0]!.query).toBe('bread b');
    expect(contract.palette.bg).toMatch(/^#/);
    expect(parseContract('{"sections":[]}', 'b', 'D')).toBeNull();
  });

  it('accepts only the role file, complete', () => {
    const raw = JSON.stringify({ files: [{ path: 'styles.css', content: '.a{}' }] });
    expect(parseRoleOutput(raw, 'design')).toBe('.a{}');
    expect(parseRoleOutput(raw, 'copy')).toBeNull();
    expect(parseRoleOutput(raw.slice(0, 30), 'design')).toBeNull();
  });

  it('strips scripts/styles from html and remote urls from css', () => {
    expect(cleanPageHtml('<body><h1>x</h1><script>1</script><style>a{}</style></body>')).toBe('<h1>x</h1>');
    expect(cleanCss('@import url(x.css); .a{background:url(https://evil.example/a.png)}')).toBe(' .a{background:none}');
  });

  it('merges all layers into one site with photos and credits', () => {
    const contract = fallbackContract('Пекарня');
    const image: CrewImage = {
      key: 'hero',
      alt: 'Хлеб',
      query: 'bread',
      dataUri: 'data:image/jpeg;base64,AAAA',
      title: 'Bread',
      author: 'Someone',
      license: 'CC BY 4.0',
      source: 'https://commons.wikimedia.org/wiki/File:Bread.jpg',
    };
    const merged = mergeCrew(
      contract,
      { copy: '<h1 class="hero-title">Хлеб</h1><img src="asset:hero" alt="Хлеб">', design: '.hero-title{color:red}', code: 'console.log(1)', helper: '@media (max-width:720px){}' },
      [image],
    );
    const html = merged.files.find((file) => file.path === 'index.html')!.content;
    const css = merged.files.find((file) => file.path === 'styles.css')!.content;
    expect(html).toContain('data:image/jpeg;base64,AAAA');
    expect(html).toContain('CC BY 4.0');
    expect(css).toContain('.hero-title{color:red}');
    expect(css).toContain('@media (max-width:720px)');
    expect(merged.problems).toEqual([]);
    const invented = mergeCrew(contract, { copy: '<h1>x</h1><img src="asset:made-up" alt="y" class="photo">', design: '.a{}' }, [image]);
    const inventedHtml = invented.files.find((file) => file.path === 'index.html')!.content;
    expect(inventedHtml).not.toContain('asset:');
    expect(inventedHtml).not.toContain('<img');
    const broken = mergeCrew(contract, { copy: '<p>x</p>', design: null, code: 'oops(' }, []);
    expect(broken.problems).toEqual(['Дизайн не был написан', 'JS не прошёл синтаксис и не подключён']);
  });
});
