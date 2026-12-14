import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  ChevronDown,
  ChevronRight,
  Copy,
  RefreshCw,
  Send,
  Terminal,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  formatReviewNotes,
  getUnsentComments,
  isCommentUnsent,
  isFileLevelComment,
  isGlobalComment,
} from '../../shared/commentFormat.js';
import { splitPathParts } from '../../shared/fileTree.js';
import { buildGuideSyncFooter } from '../../shared/guideFormat.js';
import {
  isTargetKeyStillValid,
  resolveDefaultTarget,
} from '../../shared/targetResolution.js';
import type {
  DeliveryTargetRequest,
  DiffScope,
  OrcaTargetsResponse,
  ReconciledReviewGuide,
  ReviewComment,
  WorkspaceTopology,
} from '../../shared/types.js';
import { deliverNotes, fetchOrcaTargets } from '../api.js';
import {
  COMMENT_TAGS,
  encodeCommentTag,
  getCommentTagMeta,
  parseCommentTag,
  type CommentIntentTag,
} from '../commentTags.js';
import { renderInlineProse } from './SafeGuideProse.js';

export type RightDrawerTab = 'comments' | 'deliver';

interface RightDrawerProps {
  open: boolean;
  activeTab: RightDrawerTab;
  wsPath: string;
  scope: DiffScope;
  topology: WorkspaceTopology;
  guide: ReconciledReviewGuide | null;
  orcaAvailable?: boolean;
  cliBin?: string;
  comments: ReviewComment[];
  onChangeTab: (tab: RightDrawerTab) => void;
  onClose: () => void;
  onJumpToComment: (comment: ReviewComment) => void;
  onCreateGlobalComment: (body: string) => Promise<void>;
  onEditComment: (commentId: string, body: string) => Promise<void>;
  onDeleteComment: (commentId: string) => Promise<void>;
  onCopyFormatted: (text: string) => void;
  onDelivered: (updatedComments: ReviewComment[], message: string) => void;
}

export const RightDrawer: React.FC<RightDrawerProps> = ({
  open,
  activeTab,
  wsPath,
  scope,
  topology,
  guide,
  orcaAvailable = true,
  cliBin,
  comments,
  onChangeTab,
  onClose,
  onJumpToComment,
  onCreateGlobalComment,
  onEditComment,
  onDeleteComment,
  onCopyFormatted,
  onDelivered,
}) => {
  const { t } = useTranslation();
  const [globalComposerOpen, setGlobalComposerOpen] = useState(false);
  const [globalTag, setGlobalTag] = useState<CommentIntentTag>('');
  const [globalBody, setGlobalBody] = useState('');
  const [savingGlobal, setSavingGlobal] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTag, setEditTag] = useState<CommentIntentTag>('');
  const [editBody, setEditBody] = useState('');

  // Orca delivery state
  const [targets, setTargets] = useState<OrcaTargetsResponse | null>(null);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [selectedKey, setSelectedKey] = useState('');
  const [botChatModes, setBotChatModes] = useState<Record<string, 'home' | 'new'>>({});
  const [headerNote, setHeaderNote] = useState('');
  const [previewOpen, setPreviewOpen] = useState(true);
  const [includeGuideSync, setIncludeGuideSync] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadSeqRef = useRef(0);
  const fetchedWsRef = useRef<string | null>(null);
  const userOverriddenRef = useRef(false);

  const effectiveOrcaAvailable =
    orcaAvailable !== false && (targets ? targets.orcaAvailable : true);

  const unsent = useMemo(() => getUnsentComments(comments), [comments]);

  // Clipboard copy from Comments tab is ALWAYS pure review notes without CLI sync footer
  const formattedCopyText = useMemo(() => {
    return formatReviewNotes(unsent, {
      isMultiRepo: topology.mode === 'multi-repo',
      workspaceName: topology.displayName,
      headerNote,
    });
  }, [unsent, topology.mode, topology.displayName, headerNote]);

  // Orca delivery preview mirrors POST /api/deliver: appends guide sync footer ONLY when a Guide exists
  const formattedDeliverPreview = useMemo(() => {
    return formatReviewNotes(unsent, {
      isMultiRepo: topology.mode === 'multi-repo',
      workspaceName: topology.displayName,
      headerNote,
      footerNote: guide ? buildGuideSyncFooter(wsPath, scope, cliBin) : undefined,
    });
  }, [unsent, topology.mode, topology.displayName, headerNote, guide, wsPath, scope, cliBin]);

  // Non-Orca Agent export respects the user-toggleable guide sync switch
  const formattedAgentExport = useMemo(() => {
    return formatReviewNotes(unsent, {
      isMultiRepo: topology.mode === 'multi-repo',
      workspaceName: topology.displayName,
      headerNote,
      footerNote:
        guide && includeGuideSync
          ? buildGuideSyncFooter(wsPath, scope, cliBin)
          : undefined,
    });
  }, [
    unsent,
    topology.mode,
    topology.displayName,
    headerNote,
    guide,
    includeGuideSync,
    wsPath,
    scope,
    cliBin,
  ]);

  const ownerSessionId = guide?.ownerSessionId ?? null;
  const resolution = useMemo(
    () => resolveDefaultTarget(targets, ownerSessionId),
    [targets, ownerSessionId],
  );

  const sortedComments = useMemo(() => {
    return [...comments].sort((a, b) => {
      const ag = isGlobalComment(a) ? 0 : 1;
      const bg = isGlobalComment(b) ? 0 : 1;
      if (ag !== bg) return ag - bg;
      const pathCmp = a.prefixedPath.localeCompare(b.prefixedPath);
      if (pathCmp !== 0) return pathCmp;
      if (a.startLine !== b.startLine) return a.startLine - b.startLine;
      return a.createdAt.localeCompare(b.createdAt);
    });
  }, [comments]);

  const loadTargets = useCallback(async (targetWs: string) => {
    const seq = ++loadSeqRef.current;
    setLoadingTargets(true);
    setError(null);
    try {
      const res = await fetchOrcaTargets(targetWs);
      if (seq !== loadSeqRef.current) return;
      setTargets(res);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setError(err instanceof Error ? err.message : t('drawer.loadTargetsError'));
    } finally {
      if (seq === loadSeqRef.current) {
        setLoadingTargets(false);
      }
    }
  }, [t]);

  // Unconditionally reset target cache and selection on workspace switch
  useEffect(() => {
    loadSeqRef.current += 1;
    fetchedWsRef.current = null;
    userOverriddenRef.current = false;
    setTargets(null);
    setSelectedKey('');
    setError(null);
    setLoadingTargets(false);
  }, [wsPath]);

  useEffect(() => {
    userOverriddenRef.current = false;
  }, [scope, ownerSessionId]);

  useEffect(() => {
    if (
      open &&
      activeTab === 'deliver' &&
      wsPath &&
      orcaAvailable !== false &&
      fetchedWsRef.current !== wsPath
    ) {
      fetchedWsRef.current = wsPath;
      void loadTargets(wsPath);
    }
  }, [open, activeTab, wsPath, orcaAvailable, loadTargets]);

  useEffect(() => {
    if (!targets) return;
    if (userOverriddenRef.current && isTargetKeyStillValid(targets, selectedKey)) {
      return;
    }
    userOverriddenRef.current = false;
    setSelectedKey(resolution.selectedKey);
  }, [targets, resolution, selectedKey]);

  if (!open) return null;

  const buildSelectedTarget = (): DeliveryTargetRequest | null => {
    if (!targets || !selectedKey) return null;
    if (selectedKey.startsWith('session:')) {
      const id = selectedKey.slice('session:'.length);
      const s = targets.sessions.find((item) => item.orcaSessionId === id);
      if (!s) return null;
      return {
        type: 'session',
        orcaSessionId: s.orcaSessionId,
        kind: s.kind,
        label: `${s.agent} · ${s.title}`,
      };
    }
    if (selectedKey.startsWith('bot:')) {
      const name = selectedKey.slice('bot:'.length);
      const b = targets.bots.find((item) => item.name === name);
      if (!b || b.paused) return null;
      const mode = botChatModes[b.name] ?? 'home';
      return {
        type: 'bot',
        botName: b.name,
        chatMode: mode,
        label:
          mode === 'new'
            ? t('drawer.botNewChatLabel', { name: b.name })
            : t('drawer.botHomeChatLabel', { name: b.name }),
      };
    }
    return null;
  };

  const selectedTarget = buildSelectedTarget();

  const handleManualSelect = (key: string) => {
    userOverriddenRef.current = true;
    setSelectedKey(key);
  };

  const handleSaveGlobal = async () => {
    const encoded = encodeCommentTag(globalTag, globalBody);
    if (!encoded || savingGlobal) return;
    setSavingGlobal(true);
    try {
      await onCreateGlobalComment(encoded);
      setGlobalBody('');
      setGlobalTag('');
      setGlobalComposerOpen(false);
    } finally {
      setSavingGlobal(false);
    }
  };

  const handleDeliver = async () => {
    if (!selectedTarget || unsent.length === 0 || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await deliverNotes({
        ws: wsPath,
        scope,
        target: selectedTarget,
        commentIds: unsent.map((c) => c.id),
        headerNote: headerNote.trim() || undefined,
      });
      onDelivered(
        res.comments,
        t('drawer.deliveredToast', {
          count: res.deliveredCount,
          target: res.targetLabel,
        }),
      );
      onChangeTab('comments');
    } catch (err) {
      setError(err instanceof Error ? err.message : t('drawer.sendFailed'));
    } finally {
      setSending(false);
    }
  };

  const deliverBtnLabel = sending
    ? t('drawer.sending')
    : selectedTarget?.type === 'session'
      ? t('drawer.sendToOrca', { count: unsent.length })
      : selectedTarget?.type === 'bot'
        ? t('drawer.sendToBot', { count: unsent.length })
        : t('drawer.selectTargetToSend');

  const renderCommentItem = (c: ReviewComment) => {
    const unsentFlag = isCommentUnsent(c);
    const isGlobal = isGlobalComment(c);
    const isFile = isFileLevelComment(c);
    const { baseName } = splitPathParts(c.filePath);
    const title = isGlobal ? t('comments.globalTitle') : baseName;
    const loc = isGlobal
      ? t('comments.globalLoc')
      : isFile
        ? t('comments.fileLevel')
        : c.startLine === c.endLine
          ? `L${c.startLine}`
          : `L${c.startLine}–L${c.endLine}`;
    const sideHint = !isGlobal && !isFile && c.side === 'old' ? t('comments.oldSideShort') : '';
    const isEditing = editingId === c.id;
    const parsed = parseCommentTag(c.body);
    const tagMeta = getCommentTagMeta(parsed.tag);

    if (isEditing) {
      return (
        <div
          key={c.id}
          className="vs-composer"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="vs-composer-top">
            <span className="vs-composer-loc">
              {title} · {loc}
            </span>
            <div className="vs-composer-tags">
              {COMMENT_TAGS.map((tagOpt) => (
                <button
                  key={tagOpt.key}
                  type="button"
                  className={`vs-tag-chip ${editTag === tagOpt.key ? `active ${tagOpt.cls}` : ''}`}
                  onClick={() =>
                    setEditTag((prev) => (prev === tagOpt.key ? '' : tagOpt.key))
                  }
                >
                  {t(tagOpt.labelKey)}
                </button>
              ))}
            </div>
          </div>
          <textarea
            value={editBody}
            onChange={(e) => setEditBody(e.target.value)}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                e.preventDefault();
                const encoded = encodeCommentTag(editTag, editBody);
                if (encoded) {
                  void onEditComment(c.id, encoded).then(() => setEditingId(null));
                }
              } else if (e.key === 'Escape') {
                setEditingId(null);
              }
            }}
            autoFocus
          />
          <div className="vs-composer-foot">
            <span />
            <div className="vs-composer-btns">
              <button
                type="button"
                className="vs-btn-ghost"
                onClick={() => setEditingId(null)}
              >
                {t('comments.cancel')}
              </button>
              <button
                type="button"
                className="vs-btn-primary"
                disabled={!editBody.trim()}
                onClick={async () => {
                  const encoded = encodeCommentTag(editTag, editBody);
                  if (!encoded) return;
                  await onEditComment(c.id, encoded);
                  setEditingId(null);
                }}
              >
                {t('comments.save')}
              </button>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        key={c.id}
        className="vs-drawer-item"
        onClick={() => {
          if (!isGlobal) onJumpToComment(c);
        }}
        title={isGlobal ? t('comments.globalTitle') : `${c.prefixedPath} (${loc})`}
        data-testid={`drawer-comment-${c.id}`}
      >
        <div className="vs-drawer-item-top">
          <span className="vs-drawer-item-head-left">
            {tagMeta && (
              <span className={`vs-cmt-tag ${tagMeta.cls}`}>{t(tagMeta.labelKey)}</span>
            )}
            <span className="vs-drawer-item-file">{title}</span>
            <span className="vs-cmt-loc">
              {loc}
              {sideHint}
            </span>
          </span>
          <span className={`vs-cmt-state ${!unsentFlag ? 'sent' : ''}`}>
            {unsentFlag ? t('comments.unsentShort') : t('comments.sent')}
          </span>
        </div>

        <div className="vs-drawer-item-body">{renderInlineProse(parsed.text)}</div>

        <div
          className="vs-drawer-item-foot"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            className="vs-cmt-op-btn"
            onClick={() => {
              setEditingId(c.id);
              setEditTag(parsed.tag);
              setEditBody(parsed.text);
            }}
          >
            {t('comments.edit')}
          </button>
          <button
            type="button"
            className="vs-cmt-op-btn"
            onClick={() => onCopyFormatted(c.body)}
          >
            {t('comments.copy')}
          </button>
          <button
            type="button"
            className="vs-cmt-op-btn danger"
            onClick={() => void onDeleteComment(c.id)}
          >
            {t('comments.delete')}
          </button>
        </div>
      </div>
    );
  };

  return (
    <aside className="vs-drawer" data-testid="right-drawer">
      <div className="vs-drawer-head">
        <div className="vs-drawer-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'comments'}
            className={`vs-drawer-tab ${activeTab === 'comments' ? 'active' : ''}`}
            onClick={() => onChangeTab('comments')}
            data-testid="drawer-tab-comments"
          >
            {t('drawer.tabComments', { count: comments.length })}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'deliver'}
            className={`vs-drawer-tab ${activeTab === 'deliver' ? 'active' : ''}`}
            onClick={() => onChangeTab('deliver')}
            data-testid="drawer-tab-deliver"
          >
            {effectiveOrcaAvailable
              ? t('drawer.tabSendOrca')
              : t('drawer.tabSendAgent')}
          </button>
        </div>

        <button
          type="button"
          className="vs-icon-btn"
          onClick={onClose}
          title={t('drawer.closeTitle')}
          aria-label={t('drawer.closeAria')}
        >
          <X size={13} strokeWidth={1.6} />
        </button>
      </div>

      {activeTab === 'comments' ? (
        <>
          <div className="vs-drawer-body">
            {globalComposerOpen ? (
              <div className="vs-composer">
                <div className="vs-composer-top">
                  <span className="vs-composer-loc">{t('comments.globalTitle')}</span>
                  <div className="vs-composer-tags">
                    {COMMENT_TAGS.map((tagOpt) => (
                      <button
                        key={tagOpt.key}
                        type="button"
                        className={`vs-tag-chip ${globalTag === tagOpt.key ? `active ${tagOpt.cls}` : ''}`}
                        onClick={() =>
                          setGlobalTag((prev) =>
                            prev === tagOpt.key ? '' : tagOpt.key,
                          )
                        }
                      >
                        {t(tagOpt.labelKey)}
                      </button>
                    ))}
                  </div>
                </div>
                <textarea
                  placeholder={t('comments.globalPlaceholder')}
                  value={globalBody}
                  onChange={(e) => setGlobalBody(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      void handleSaveGlobal();
                    } else if (e.key === 'Escape') {
                      setGlobalComposerOpen(false);
                    }
                  }}
                  autoFocus
                  data-testid="global-comment-textarea"
                />
                <div className="vs-composer-foot">
                  <span />
                  <div className="vs-composer-btns">
                    <button
                      type="button"
                      className="vs-btn-ghost"
                      onClick={() => setGlobalComposerOpen(false)}
                    >
                      {t('comments.cancel')}
                    </button>
                    <button
                      type="button"
                      className="vs-btn-primary"
                      disabled={savingGlobal || !globalBody.trim()}
                      onClick={() => void handleSaveGlobal()}
                      data-testid="save-global-comment-btn"
                    >
                      {t('comments.addComment')}
                    </button>
                  </div>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className="vs-btn-ghost vs-add-global-btn"
                onClick={() => setGlobalComposerOpen(true)}
                data-testid="add-global-comment-btn"
              >
                {t('drawer.addGlobalButton')}
              </button>
            )}

            {sortedComments.length === 0 && !globalComposerOpen && (
              <div className="vs-drawer-empty">{t('drawer.empty')}</div>
            )}

            {sortedComments.map(renderCommentItem)}
          </div>

          <div className="vs-drawer-foot">
            <button
              type="button"
              className="vs-btn-ghost"
              disabled={!formattedCopyText}
              onClick={() => onCopyFormatted(formattedCopyText)}
              data-testid="copy-feedback-btn"
            >
              {t('drawer.copyAll')}
            </button>
            <button
              type="button"
              className="vs-btn-primary"
              disabled={unsent.length === 0}
              onClick={() => onChangeTab('deliver')}
              data-testid="go-deliver-btn"
            >
              {t('drawer.previewAndSend', { count: unsent.length })}
            </button>
          </div>
        </>
      ) : !effectiveOrcaAvailable ? (
        <>
          <div className="vs-drawer-body" data-testid="agent-export-panel">
            <div className="deliver-toolbar">
              <span className="drawer-section-heading">
                {t('drawer.exportHeading', { count: unsent.length })}
              </span>
            </div>

            <div className="deliver-section">
              <div className="drawer-section-heading">
                {t('drawer.headerNoteHeading')}
              </div>
              <input
                type="text"
                className="text-input full"
                placeholder={t('drawer.headerNotePlaceholder')}
                value={headerNote}
                onChange={(e) => setHeaderNote(e.target.value)}
              />
            </div>

            {guide && (
              <div className="deliver-sync-toggle" data-testid="guide-sync-toggle-row">
                <span className="deliver-sync-toggle-label">
                  {t('drawer.includeSyncPrefix')}{' '}
                  <code className="vs-code">[guidediff-pair]</code>
                </span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={includeGuideSync}
                  className={`toggle-switch ${includeGuideSync ? 'on' : ''}`}
                  onClick={() => setIncludeGuideSync((v) => !v)}
                  data-testid="toggle-guide-sync-footer"
                />
              </div>
            )}

            <div className="deliver-section">
              <div className="drawer-section-heading">
                {t('drawer.previewHeading')}
              </div>
              <pre className="vs-md-preview" data-testid="notes-preview">
                {formattedAgentExport || t('drawer.noPendingNotes')}
              </pre>
            </div>
          </div>

          <div className="vs-drawer-foot">
            <button
              type="button"
              className="vs-btn-primary drawer-full-btn"
              disabled={!formattedAgentExport}
              onClick={() => onCopyFormatted(formattedAgentExport)}
              data-testid="copy-for-agent-btn"
            >
              <Copy size={12} />
              {t('drawer.copyForAgent')}
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="vs-drawer-body">
            <div className="deliver-toolbar">
              <span className="drawer-section-heading">
                {t('drawer.deliverTargetsHeading', { count: unsent.length })}
              </span>
              <button
                type="button"
                className="vs-icon-btn"
                onClick={() => {
                  fetchedWsRef.current = wsPath;
                  void loadTargets(wsPath);
                }}
                disabled={loadingTargets}
                title={t('drawer.refreshTargetsTitle')}
                aria-label={t('drawer.refreshTargetsTitle')}
                data-testid="refresh-targets-btn"
              >
                <RefreshCw size={12} className={loadingTargets ? 'spin' : ''} />
              </button>
            </div>

            {error && <div className="alert-box danger">{error}</div>}

            {targets && !targets.orcaAvailable && (
              <div className="alert-box amber">{t('drawer.orcaUnavailableNotice')}</div>
            )}

            {targets?.orcaAvailable && resolution.pairedSessionOffline && (
              <div
                className="alert-box amber"
                data-testid="paired-session-offline-alert"
              >
                {t('drawer.pairedOfflineNotice')}
              </div>
            )}

            {targets?.orcaAvailable && !selectedTarget && (
              <div className="guide-select-hint" data-testid="deliver-select-hint">
                {resolution.matchedWorkspaceSessionCount >= 2
                  ? t('drawer.multiSessionsHint', {
                      count: resolution.matchedWorkspaceSessionCount,
                    })
                  : t('drawer.noUniqueSessionHint')}
              </div>
            )}

            <div className="deliver-section">
              <div className="drawer-section-heading">
                {t('drawer.activeSessionsHeading', {
                  count: resolution.orderedSessions.length,
                })}
              </div>
              <div className="target-list">
                {resolution.orderedSessions.slice(0, 10).map((s) => {
                  const key = `session:${s.orcaSessionId}`;
                  const isSelected = selectedKey === key;
                  const isPaired = resolution.pairedSessionId === s.orcaSessionId;
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`target-card ${isSelected ? 'selected' : ''}`}
                      onClick={() => handleManualSelect(key)}
                      data-testid={`deliver-target-session-${s.orcaSessionId}`}
                    >
                      <div className="target-card-top">
                        <span className="target-card-title">
                          {s.kind === 'terminal' && <Terminal size={11} />}
                          {s.title}
                        </span>
                        <span className="target-card-badges">
                          {isPaired && (
                            <span
                              className="chip-accent"
                              data-testid="badge-paired-session"
                            >
                              {t('drawer.pairedBadge')}
                            </span>
                          )}
                          {!isPaired && s.matchesWorkspace && (
                            <span
                              className="chip-success"
                              data-testid="badge-workspace-session"
                            >
                              {t('drawer.workspaceBadge')}
                            </span>
                          )}
                          <span className="chip-subtle">{s.agent}</span>
                        </span>
                      </div>
                      <span className="target-card-sub">
                        {s.workspace || s.repo || s.orcaSessionId.slice(0, 12)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="deliver-section">
              <div className="drawer-section-heading">
                {t('drawer.orcaBotsHeading', { count: targets?.bots.length ?? 0 })}
              </div>
              <div className="target-list">
                {(targets?.bots ?? []).map((b) => {
                  const key = `bot:${b.name}`;
                  const isSelected = selectedKey === key;
                  const mode = botChatModes[b.name] ?? 'home';
                  return (
                    <div
                      key={key}
                      role="button"
                      tabIndex={b.paused ? -1 : 0}
                      aria-disabled={b.paused}
                      className={`target-card ${isSelected ? 'selected' : ''} ${b.paused ? 'disabled' : ''}`}
                      onClick={() => {
                        if (!b.paused) handleManualSelect(key);
                      }}
                      onKeyDown={(e) => {
                        if (!b.paused && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          handleManualSelect(key);
                        }
                      }}
                      data-testid={`deliver-target-bot-${b.name}`}
                    >
                      <div className="target-card-top">
                        <span className="target-card-title">
                          <Bot size={12} />
                          {b.name}
                        </span>
                        {b.paused ? (
                          <span className="chip-amber">{t('drawer.pausedBadge')}</span>
                        ) : (
                          <div
                            className="mini-segmented"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <button
                              type="button"
                              className={`mini-seg-btn ${mode === 'home' ? 'active' : ''}`}
                              onClick={() => {
                                setBotChatModes((prev) => ({
                                  ...prev,
                                  [b.name]: 'home',
                                }));
                                handleManualSelect(key);
                              }}
                            >
                              {t('drawer.botHomeChat')}
                            </button>
                            <button
                              type="button"
                              className={`mini-seg-btn ${mode === 'new' ? 'active' : ''}`}
                              onClick={() => {
                                setBotChatModes((prev) => ({
                                  ...prev,
                                  [b.name]: 'new',
                                }));
                                handleManualSelect(key);
                              }}
                            >
                              {t('drawer.botNewChat')}
                            </button>
                          </div>
                        )}
                      </div>
                      {b.specialty && (
                        <span className="target-card-sub" title={b.specialty}>
                          {b.specialty}
                        </span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="deliver-section">
              <div className="drawer-section-heading">
                {t('drawer.headerNoteHeading')}
              </div>
              <input
                type="text"
                className="text-input full"
                placeholder={t('drawer.headerNotePlaceholder')}
                value={headerNote}
                onChange={(e) => setHeaderNote(e.target.value)}
              />
            </div>

            <div className="deliver-section">
              <button
                type="button"
                className="preview-toggle-btn"
                onClick={() => setPreviewOpen((v) => !v)}
                data-testid="toggle-preview-btn"
              >
                {previewOpen ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                <span>
                  {guide
                    ? t('drawer.previewTogglePaired')
                    : t('drawer.previewToggleDefault')}
                </span>
              </button>
              {previewOpen && (
                <pre className="vs-md-preview" data-testid="notes-preview">
                  {formattedDeliverPreview || t('drawer.noPendingNotes')}
                </pre>
              )}
            </div>
          </div>

          <div className="vs-drawer-foot">
            <button
              type="button"
              className="vs-btn-ghost"
              disabled={!formattedCopyText}
              onClick={() => onCopyFormatted(formattedCopyText)}
              data-testid="deliver-copy-feedback-btn"
            >
              {t('drawer.copyMarkdown')}
            </button>
            <button
              type="button"
              className="vs-btn-primary"
              disabled={!selectedTarget || unsent.length === 0 || sending}
              onClick={() => void handleDeliver()}
              data-testid="confirm-deliver-btn"
            >
              <Send size={12} />
              <span>{deliverBtnLabel}</span>
            </button>
          </div>
        </>
      )}
    </aside>
  );
};
