'use client';

import { useMemo, useState, type ReactNode } from 'react';
import { copyToClipboard } from '@/lib/client/storage';
import { CheckIcon, CopyIcon } from './Icons';

function nodeText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { children?: ReactNode } }).props;
    return nodeText(props?.children);
  }
  return '';
}

function findLanguage(node: ReactNode): string {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findLanguage(child);
      if (found) return found;
    }
    return '';
  }
  if (node && typeof node === 'object' && 'props' in node) {
    const props = (node as { props?: { className?: string; children?: ReactNode } }).props;
    const match = /language-([\w+#.-]+)/.exec(props?.className ?? '');
    if (match) return match[1];
    return findLanguage(props?.children);
  }
  return '';
}

export function CodeBlock({ children }: { children: ReactNode }) {
  const [copied, setCopied] = useState(false);
  const text = useMemo(() => nodeText(children).replace(/\n$/, ''), [children]);
  const language = useMemo(() => findLanguage(children), [children]);

  const handleCopy = async () => {
    const ok = await copyToClipboard(text);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
  };

  return (
    <div className="code-block">
      <div className="code-head">
        <span className="code-lang">{language || 'code'}</span>
        <button type="button" className="code-copy" onClick={handleCopy} aria-label="Copy code">
          {copied ? <CheckIcon className="h-3.5 w-3.5" /> : <CopyIcon className="h-3.5 w-3.5" />}
          {copied ? 'Copied' : 'Copy'}
        </button>
      </div>
      <pre>{children}</pre>
    </div>
  );
}
