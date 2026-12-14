import React, { useEffect, useMemo, useState } from 'react';
import { Check, Search } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { scoreFileSearch, splitPathParts } from '../../shared/fileTree.js';
import type { DiffFileSummary } from '../../shared/types.js';

interface QuickOpenModalProps {
  open: boolean;
  files: DiffFileSummary[];
  isMultiRepo: boolean;
  onClose: () => void;
  onSelectFile: (fileId: string) => void;
}

export const QuickOpenModal: React.FC<QuickOpenModalProps> = ({
  open,
  files,
  isMultiRepo,
  onClose,
  onSelectFile,
}) => {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [selectedIdx, setSelectedIdx] = useState(0);

  useEffect(() => {
    if (open) {
      setQuery('');
      setSelectedIdx(0);
    }
  }, [open]);

  const matches = useMemo(() => {
    const scored: Array<{ file: DiffFileSummary; score: number }> = [];
    for (const f of files) {
      const score = scoreFileSearch(f, query);
      if (score !== null) {
        scored.push({ file: f, score });
      }
    }
    scored.sort((a, b) => b.score - a.score || a.file.prefixedPath.localeCompare(b.file.prefixedPath));
    return scored.slice(0, 40).map((s) => s.file);
  }, [files, query]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [query]);

  if (!open) return null;

  const commitSelection = (file: DiffFileSummary | undefined) => {
    if (!file) return;
    onSelectFile(file.id);
    onClose();
  };

  return (
    <div
      className="modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      data-testid="quick-open-modal"
    >
      <div className="quick-open-panel">
        <div className="quick-open-input-row">
          <Search size={14} className="muted-icon" />
          <input
            type="text"
            className="quick-open-input"
            placeholder={t('quickOpen.placeholder')}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                onClose();
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                setSelectedIdx((i) => Math.min(matches.length - 1, i + 1));
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setSelectedIdx((i) => Math.max(0, i - 1));
              } else if (e.key === 'Enter') {
                e.preventDefault();
                commitSelection(matches[selectedIdx]);
              }
            }}
            autoFocus
            data-testid="quick-open-input"
          />
          <span className="kbd-pill">Esc</span>
        </div>

        <div className="quick-open-list">
          {matches.length === 0 && (
            <div className="popover-empty">{t('quickOpen.noMatches')}</div>
          )}
          {matches.map((f, idx) => {
            const { dirPrefix, baseName } = splitPathParts(f.path);
            const isSelected = idx === selectedIdx;
            return (
              <button
                key={f.id}
                type="button"
                className={`quick-open-item ${isSelected ? 'selected' : ''}`}
                onMouseEnter={() => setSelectedIdx(idx)}
                onClick={() => commitSelection(f)}
              >
                <div className="quick-open-item-left">
                  {isMultiRepo && <span className="chip-subtle">{f.repoName}</span>}
                  <span className="file-path-base">{baseName}</span>
                  {dirPrefix && <span className="file-path-dir">{dirPrefix}</span>}
                </div>
                <div className="quick-open-item-right">
                  {f.additions > 0 && <span className="stat-add">+{f.additions}</span>}
                  {f.deletions > 0 && <span className="stat-del">−{f.deletions}</span>}
                  {f.viewedStatus === 'viewed' && (
                    <Check size={12} className="success-icon" />
                  )}
                </div>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
