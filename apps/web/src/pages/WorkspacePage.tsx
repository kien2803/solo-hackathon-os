import { useEffect, useMemo, useState } from 'react';
import { useApp } from '../store/useApp';
import { api } from '../api/client';
import type { WorkspaceFile } from '@shos/shared';

interface ArtifactVersion { version: number; note: string; createdBy: string; createdAt: string }

export default function WorkspacePage() {
  const { currentProjectId, artifacts } = useApp();
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState('');
  const [versions, setVersions] = useState<ArtifactVersion[]>([]);
  const [err, setErr] = useState('');

  const load = () => {
    if (!currentProjectId) return;
    api.listFiles(currentProjectId).then(setFiles).catch(e => setErr(String(e)));
  };
  useEffect(load, [currentProjectId]);

  const open = async (path: string) => {
    setSelected(path); setErr(''); setVersions([]);
    try {
      const f = await api.readFile(currentProjectId!, path);
      setContent(f.content);
      // Change history (R3): registered artifacts carry a version log.
      const art = artifactByPath.get(path);
      if (art) {
        api.artifactVersions(art.id).then(setVersions).catch(() => {});
      }
    } catch (e) { setContent(''); setErr(String(e)); }
  };

  // artifact map for annotating the tree
  const artifactByPath = useMemo(
    () => new Map(artifacts.map(a => [a.path, a])),
    [artifacts],
  );

  return (
    <div>
      <h1 className="page-title">Workspace</h1>
      <p className="page-sub">
        Shared workspace — every file an agent reads or produces lives inside
        this boundary. ◈ marks registered artifacts.
      </p>
      {err && <div className="error-banner">{err}</div>}
      <div className="workspace-split">
        <div className="card file-tree">
          {files.map(f => (
            <div
              key={f.path}
              className={`frow ${f.kind === 'dir' ? 'dir' : ''} ${selected === f.path ? 'active' : ''}`}
              style={{ paddingLeft: 8 + f.path.split('/').length * 12 }}
              onClick={() => f.kind === 'file' && open(f.path)}
            >
              {f.kind === 'dir' ? '▸ ' : ''}
              {f.path.split('/').pop()}
              {artifactByPath.has(f.path) && ' ◈'}
            </div>
          ))}
          {files.length === 0 && <div className="empty">Empty workspace.</div>}
        </div>
        <div className="card file-view">
          {selected ? (
            <>
              <div className="fpath">
                {selected}
                {artifactByPath.has(selected) && (
                  <span> · artifact v{artifactByPath.get(selected)!.version} · owner @{artifactByPath.get(selected)!.ownerAgent}</span>
                )}
              </div>
              {versions.length > 0 && (
                <div className="dim" style={{ fontSize: 12, padding: '4px 0', borderBottom: '1px solid var(--border, #333)' }}>
                  History: {versions.map(v =>
                    `v${v.version} ${v.note ? `(${v.note}) ` : ''}by ${v.createdBy} · ${new Date(v.createdAt).toLocaleString()}`
                  ).join('  |  ')}
                </div>
              )}
              <pre>{content || <span className="dim">(empty file)</span>}</pre>
            </>
          ) : (
            <div className="empty">Select a file to view.</div>
          )}
        </div>
      </div>
    </div>
  );
}
