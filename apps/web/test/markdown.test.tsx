import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { Markdown } from '../src/components/Markdown';

const render = (content: string) => renderToStaticMarkup(<Markdown content={content} />);

describe('Markdown links', () => {
  it('renders safe links as clickable anchors', () => {
    const html = render('[docs](https://example.com/docs) and [mail](mailto:me@example.com)');
    expect(html).toContain('href="https://example.com/docs"');
    expect(html).toContain('href="mailto:me@example.com"');
    expect(html).toContain('rel="noreferrer noopener"');
  });

  it('renders javascript: and other unsafe links as plain text', () => {
    const html = render('[click me](javascript:alert(document.cookie)) [x](data:text/html,hi) [rel](/chat)');
    expect(html).not.toContain('<a');
    expect(html).not.toContain('javascript:');
    expect(html).toContain('click me');
    expect(html).toContain('markdown-unsafe-link');
  });
});
