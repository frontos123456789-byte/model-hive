import { describe, expect, it } from 'vitest';
import { classifyTask } from '../src/routing/classifier.js';
import { BundleStreamTracker, parseBundle } from '../src/code/parser.js';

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
