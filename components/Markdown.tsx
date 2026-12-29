'use client';

import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import { CodeBlock } from './CodeBlock';

const components: Components = {
  a(props) {
    const { node, children, ...rest } = props;
    void node;
    return (
      <a {...rest} target="_blank" rel="noopener noreferrer nofollow">
        {children}
      </a>
    );
  },
  pre(props) {
    const { node, children } = props;
    void node;
    return <CodeBlock>{children}</CodeBlock>;
  },
  table(props) {
    const { node, children } = props;
    void node;
    return (
      <div className="table-wrap">
        <table>{children}</table>
      </div>
    );
  },
};

/**
 * Renders model markdown safely: no raw HTML is ever rendered, links open in a
 * new tab with rel protections, and code blocks are syntax highlighted.
 */
export function Markdown({ content }: { content: string }) {
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[[rehypeHighlight, { detect: false, ignoreMissing: true }]]}
        components={components}
      >
        {content}
      </ReactMarkdown>
    </div>
  );
}
