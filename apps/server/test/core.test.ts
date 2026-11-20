import { describe, expect, it } from 'vitest';
import { classifyTask } from '../src/routing/classifier.js';
import { BundleStreamTracker, extractLiveFiles, parseBundle } from '../src/code/parser.js';

describe('live file extraction from a partial bundle stream', () => {
  const full = JSON.stringify({
    name: 'x',
    kind: 'static',
    entry: 'index.html',
    files: [
      { path: 'index.html', content: '<h1 class="t">Привет "мир"</h1>\n<p>ok</p>' },
      { path: 'style.css', content: '.t { color: red; }\n' },
    ],
  });

  it('decodes complete files with escapes', () => {
    const files = extractLiveFiles(full);
    expect(files.map((file) => file.path)).toEqual(['index.html', 'style.css']);
    expect(files[0]).toEqual({ path: 'index.html', content: '<h1 class="t">Привет "мир"</h1>\n<p>ok</p>', complete: true });
  });

  it('returns a valid prefix at every cut point, never a broken escape', () => {
    for (let cut = 0; cut <= full.length; cut++) {
      const files = extractLiveFiles(full.slice(0, cut));
      const html = files.find((file) => file.path === 'index.html');
      if (html) expect('<h1 class="t">Привет "мир"</h1>\n<p>ok</p>'.startsWith(html.content)).toBe(true);
      const css = files.find((file) => file.path === 'style.css');
      if (css) expect('.t { color: red; }\n'.startsWith(css.content)).toBe(true);
    }
  });

  it('marks the file being written as incomplete', () => {
    const cut = full.indexOf('color: red');
    const files = extractLiveFiles(full.slice(0, cut));
    expect(files[0]?.complete).toBe(true);
    expect(files[1]).toEqual({ path: 'style.css', content: '.t { ', complete: false });
  });

  it('is exposed by the stream tracker', () => {
    const tracker = new BundleStreamTracker();
    tracker.append(full.slice(0, 80));
    tracker.append(full.slice(80));
    expect(tracker.liveFiles()).toHaveLength(2);
  });
});

describe('task classifier', () => {
  it('detects code tasks fast', () => {
    const result = classifyTask('Сделай игру на canvas с космическим кораблём и счётом. Нужен HTML/CSS/JS.');
    expect(result.task).toBe('code');
    expect(result.confidence).toBeGreaterThan(0.5);
    expect(result.latencyMs).toBeLessThan(50);
  });

  it('detects translation', () => {
    const result = classifyTask('Переведи этот текст на английский и предложи три тона.');
    expect(result.task).toBe('translation');
  });

  it('detects long context by size', () => {
    const result = classifyTask(`Проанализируй документ. ${'очень длинный текст '.repeat(4_000)}`);
    expect(result.task).toBe('long_context');
  });
});

describe('bundle parser', () => {
  it('parses a JSON bundle with fenced prose around it', () => {
    const raw =
      'Вот проект:\\n```json\\n' +
      JSON.stringify({
        name: 'Test',
        kind: 'static',
        entry: 'index.html',
        files: [
          { path: 'index.html', content: '<!doctype html><html><body><h1>Hello</h1><script src="app.js"></script></body></html>' },
          { path: 'app.js', content: 'console.log("ok")' },
        ],
      }) +
      '\\n```';
    const result = parseBundle(raw);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.bundle.kind).toBe('static');
      expect(result.bundle.entry).toBe('index.html');
      expect(result.bundle.files).toHaveLength(2);
    }
  });

  it('rejects unsafe paths', () => {
    const result = parseBundle(
      JSON.stringify({
        files: [{ path: '../escape.js', content: 'x' }, { path: 'index.html', content: '<html></html>' }],
      }),
    );
    expect(result.ok).toBe(false);
  });

  it('tracks the active file and line from a token stream', () => {
    const tracker = new BundleStreamTracker();
    tracker.append('{"files":[{"path":"index.html","content":"line1\\nline2\\nline3');
    const snapshot = tracker.snapshot();
    expect(snapshot.file).toBe('index.html');
    expect(snapshot.line).toBe(3);
    expect(tracker.text).toContain('line3');
  });
});
