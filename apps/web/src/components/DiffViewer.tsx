// Diff viewer — renders a unified-diff or diff-stat text with line
// colouring. Plain text in, coloured lines out; no parsing beyond
// per-line prefixes (honest display, no invented structure).
export default function DiffViewer({ text, title }: { text: string; title?: string }) {
  const lines = text.split('\n');
  return (
    <div className="diff-viewer">
      {title && <div className="diff-head">{title}</div>}
      <pre className="diff-body">
        {lines.map((l, i) => {
          const cls = l.startsWith('+++') || l.startsWith('---') ? 'diff-meta'
            : l.startsWith('+') ? 'diff-add'
            : l.startsWith('-') ? 'diff-del'
            : /^(@@|diff --git|index |new file|deleted file|Binary)/.test(l) ? 'diff-meta'
            : /\|\s*\d+\s*[+-]/.test(l) ? 'diff-stat'
            : '';
          return <span key={i} className={cls}>{l}{'\n'}</span>;
        })}
      </pre>
    </div>
  );
}
