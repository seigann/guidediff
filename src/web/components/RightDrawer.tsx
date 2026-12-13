import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  ChevronRight,
  Copy,
  Globe,
  MessageSquare,
  Pencil,
  Plus,
  RefreshCw,
  Send,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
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
  const [globalComposerOpen, setGlobalComposerOpen] = useState(false);
  const [globalBody, setGlobalBody] = useState('');
  const [savingGlobal, setSavingGlobal] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editBody, setEditBody] = useState('');

  // Orca delivery state
  const [targets, setTargets] = useState<OrcaTargetsResponse | null>(null);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [selectedKey, setSelectedKey] = useState('');
  const [botChatModes, setBotChatModes] = useState<Record<string, 'home' | 'new'>>({});
  const [headerNote, setHeaderNote] = useState('');
  const [previewOpen, setPreviewOpen] = useState(false);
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

  // Non-Orca Agent export respects the user-toggleable guide sync switch (default ON when a Guide exists)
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

  const groupedComments = useMemo(() => {
    const globalList: ReviewComment[] = [];
    const byFile = new Map<
      string,
      { repoName: string; prefixedPath: string; items: ReviewComment[] }
    >();

    for (const c of comments) {
      if (isGlobalComment(c)) {
        globalList.push(c);
        continue;
      }
      const key = `${c.repoId}:${c.filePath}`;
      let entry = byFile.get(key);
      if (!entry) {
        entry = { repoName: c.repoName, prefixedPath: c.prefixedPath, items: [] };
        byFile.set(key, entry);
      }
      entry.items.push(c);
    }

    for (const entry of byFile.values()) {
      entry.items.sort((a, b) => a.startLine - b.startLine);
    }

    return {
      globalList,
      fileGroups: Array.from(byFile.entries()).sort((a, b) =>
        a[1].prefixedPath.localeCompare(b[1].prefixedPath),
      ),
    };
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
      setError(err instanceof Error ? err.message : '加载 Orca 目标失败');
    } finally {
      if (seq === loadSeqRef.current) {
        setLoadingTargets(false);
      }
    }
  }, []);

  // Unconditionally reset target cache and selection on workspace switch (prevents cross-workspace bleed)
  useEffect(() => {
    loadSeqRef.current += 1;
    fetchedWsRef.current = null;
    userOverriddenRef.current = false;
    setTargets(null);
    setSelectedKey('');
    setError(null);
    setLoadingTargets(false);
  }, [wsPath]);

  // Re-evaluate default target when scope or paired ownerSessionId changes
  useEffect(() => {
    userOverriddenRef.current = false;
  }, [scope, ownerSessionId]);

  // Fetch targets when opening deliver tab for a new workspace (only when Orca is available)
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

  // Apply unified 3-tier default target resolution unless user explicitly overrode with a still-valid target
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
        label: mode === 'new' ? `bot:${b.name} (新建专题会话)` : `bot:${b.name} (主会话)`,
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
    if (!globalBody.trim() || savingGlobal) return;
    setSavingGlobal(true);
    try {
      await onCreateGlobalComment(globalBody.trim());
      setGlobalBody('');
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
        `已发送 ${res.deliveredCount} 条备注至 ${res.targetLabel}`,
      );
      onChangeTab('comments');
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送失败');
    } finally {
      setSending(false);
    }
  };

  const deliverBtnLabel = sending
    ? '发送中...'
    : selectedTarget?.type === 'session'
      ? '发送给会话'
      : selectedTarget?.type === 'bot'
        ? '发送给 Bot'
        : '选择目标后发送';

  const renderCommentItem = (c: ReviewComment) => {
    const unsentFlag = isCommentUnsent(c);
    const isGlobal = isGlobalComment(c);
    const isFile = isFileLevelComment(c);
    const loc = isGlobal
      ? '全局'
      : isFile
        ? '文件'
        : c.startLine === c.endLine
          ? `L${c.startLine}`
          : `L${c.startLine}–${c.endLine}`;
    const isEditing = editingId === c.id;

    return (
      <div
        key={c.id}
        className="drawer-comment-item"
        onClick={() => {
          if (!isGlobal && !isEditing) onJumpToComment(c);
        }}
        data-testid={`drawer-comment-${c.id}`}
      >
        <div className="drawer-comment-top">
          <div className="drawer-comment-badges">
            <span className="drawer-loc-tag">
              {loc}
              {!isGlobal && !isFile && c.side === 'old' ? ' old' : ''}
            </span>
            {unsentFlag ? (
              <span className="chip-accent">待发送</span>
            ) : (
              <span className="chip-success">
                <Check size={9} />
                已发送
              </span>
            )}
          </div>
          <div
            className="drawer-comment-actions"
            onClick={(e) => e.stopPropagation()}
          >
            {!isEditing && (
              <button
                type="button"
                className="micro-icon-btn"
                onClick={() => {
                  setEditingId(c.id);
                  setEditBody(c.body);
                }}
                title="编辑"
              >
                <Pencil size={11} />
              </button>
            )}
            <button
              type="button"
              className="micro-icon-btn"
              onClick={() => onCopyFormatted(c.body)}
              title="复制"
            >
              <Copy size={11} />
            </button>
            <button
              type="button"
              className="micro-icon-btn danger"
              onClick={() => onDeleteComment(c.id)}
              title="删除"
            >
              <Trash2 size={11} />
            </button>
          </div>
        </div>

        {isEditing ? (
          <div
            className="inline-edit-wrap"
            onClick={(e) => e.stopPropagation()}
          >
            <textarea
              className="composer-textarea"
              value={editBody}
              onChange={(e) => setEditBody(e.target.value)}
              autoFocus
            />
            <div className="composer-footer-right">
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => setEditingId(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary btn-xs"
                disabled={!editBody.trim()}
                onClick={async () => {
                  await onEditComment(c.id, editBody.trim());
                  setEditingId(null);
                }}
              >
                保存
              </button>
            </div>
          </div>
        ) : (
          <div className="drawer-comment-body">{c.body}</div>
        )}
      </div>
    );
  };

  return (
    <aside className="right-drawer" data-testid="right-drawer">
      <div className="right-drawer-header">
        <div className="right-drawer-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'comments'}
            className={`drawer-tab-btn ${activeTab === 'comments' ? 'active' : ''}`}
            onClick={() => onChangeTab('comments')}
            data-testid="drawer-tab-comments"
          >
            <MessageSquare size={12} />
            <span>批注清单</span>
            {comments.length > 0 && (
              <span className="drawer-tab-count">{comments.length}</span>
            )}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'deliver'}
            className={`drawer-tab-btn ${activeTab === 'deliver' ? 'active' : ''}`}
            onClick={() => onChangeTab('deliver')}
            data-testid="drawer-tab-deliver"
          >
            <Send size={12} />
            <span>{effectiveOrcaAvailable ? '发送到 Orca' : '发送给 Agent'}</span>
            {unsent.length > 0 && (
              <span className="drawer-tab-count accent">{unsent.length}</span>
            )}
          </button>
        </div>

        <button
          type="button"
          className="micro-icon-btn"
          onClick={onClose}
          title="收起右侧抽屉 (Mod+.)"
          aria-label="关闭右侧抽屉"
        >
          <X size={14} />
        </button>
      </div>

      {activeTab === 'comments' ? (
        <>
          <div className="right-drawer-body">
            <div className="global-comment-header">
              <span className="drawer-section-heading">
                <Globe size={11} />
                全局评审意见
              </span>
              <button
                type="button"
                className="composer-link-btn"
                onClick={() => setGlobalComposerOpen((v) => !v)}
                data-testid="add-global-comment-btn"
              >
                <Plus size={11} />
                全局备注
              </button>
            </div>

            {globalComposerOpen && (
              <div className="global-composer-box">
                <textarea
                  className="composer-textarea"
                  placeholder="输入整体评审结论、跨文件架构建议..."
                  value={globalBody}
                  onChange={(e) => setGlobalBody(e.target.value)}
                  onKeyDown={(e) => {
                    if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                      e.preventDefault();
                      handleSaveGlobal();
                    } else if (e.key === 'Escape') {
                      setGlobalComposerOpen(false);
                    }
                  }}
                  autoFocus
                  data-testid="global-comment-textarea"
                />
                <div className="composer-footer-right">
                  <button
                    type="button"
                    className="btn btn-xs"
                    onClick={() => setGlobalComposerOpen(false)}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-xs"
                    disabled={savingGlobal || !globalBody.trim()}
                    onClick={handleSaveGlobal}
                    data-testid="save-global-comment-btn"
                  >
                    保存
                  </button>
                </div>
              </div>
            )}

            {groupedComments.globalList.length > 0 && (
              <div className="drawer-file-group">
                {groupedComments.globalList.map(renderCommentItem)}
              </div>
            )}

            {comments.length === 0 && !globalComposerOpen && (
              <div className="drawer-empty">
                <p>暂无批注</p>
                <span>悬停任意代码行点击 + 或拖拽多行号即可添加行级备注。</span>
              </div>
            )}

            {groupedComments.fileGroups.map(([key, group]) => {
              const { dirPrefix, baseName } = splitPathParts(group.prefixedPath);
              return (
                <div key={key} className="drawer-file-group">
                  <div className="drawer-file-group-title" title={group.prefixedPath}>
                    {dirPrefix && <span className="file-path-dir">{dirPrefix}</span>}
                    <span className="file-path-base">{baseName}</span>
                  </div>
                  {group.items.map(renderCommentItem)}
                </div>
              );
            })}
          </div>

          <div className="right-drawer-footer">
            <button
              type="button"
              className="btn btn-xs"
              disabled={!formattedCopyText}
              onClick={() => onCopyFormatted(formattedCopyText)}
              data-testid="copy-feedback-btn"
            >
              <Copy size={12} />
              复制备注
            </button>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={unsent.length === 0}
              onClick={() => onChangeTab('deliver')}
              data-testid="go-deliver-btn"
            >
              <Send size={12} />
              {effectiveOrcaAvailable
                ? `发送到 Orca (${unsent.length})`
                : `发送给 Agent (${unsent.length})`}
            </button>
          </div>
        </>
      ) : !effectiveOrcaAvailable ? (
        <>
          <div className="right-drawer-body" data-testid="agent-export-panel">
            <div className="deliver-toolbar">
              <span className="drawer-section-heading">
                导出批注给 Coding Agent（{unsent.length} 条待发送）
              </span>
            </div>

            <div className="deliver-section">
              <div className="drawer-section-heading">附加说明（可选）</div>
              <input
                type="text"
                className="text-input full"
                placeholder="例如：请按以下评审意见逐项修复并补单测"
                value={headerNote}
                onChange={(e) => setHeaderNote(e.target.value)}
              />
            </div>

            {guide && (
              <div className="deliver-sync-toggle" data-testid="guide-sync-toggle-row">
                <span className="deliver-sync-toggle-label">
                  附带导读同轮同步指令 <code>[guidediff-pair]</code>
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
              <div className="drawer-section-heading">格式化批注预览</div>
              <pre className="preview-box preview-box-tall" data-testid="notes-preview">
                {formattedAgentExport || '当前没有待发送的备注。'}
              </pre>
            </div>
          </div>

          <div className="right-drawer-footer">
            <button
              type="button"
              className="btn btn-primary btn-xs drawer-full-btn"
              disabled={!formattedAgentExport}
              onClick={() => onCopyFormatted(formattedAgentExport)}
              data-testid="copy-for-agent-btn"
            >
              <Copy size={12} />
              复制批注（粘贴给 Agent）
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="right-drawer-body">
            <div className="deliver-toolbar">
              <span className="drawer-section-heading">
                选择投递目标（{unsent.length} 条待发送）
              </span>
              <button
                type="button"
                className="micro-icon-btn"
                onClick={() => {
                  fetchedWsRef.current = wsPath;
                  void loadTargets(wsPath);
                }}
                disabled={loadingTargets}
                title="刷新活跃会话与 Orca Bot"
                data-testid="refresh-targets-btn"
              >
                <RefreshCw size={12} className={loadingTargets ? 'spin' : ''} />
              </button>
            </div>

            {error && <div className="alert-box danger">{error}</div>}

            {targets && !targets.orcaAvailable && (
              <div className="alert-box amber">
                当前未检测到本地 Orca 运行时，可点击底部「复制备注」直接粘贴给 Agent。
              </div>
            )}

            {targets?.orcaAvailable && resolution.pairedSessionOffline && (
              <div
                className="alert-box amber"
                data-testid="paired-session-offline-alert"
              >
                原配对会话已结束，已自动降级匹配可用目标。
              </div>
            )}

            {targets?.orcaAvailable && !selectedTarget && (
              <div className="guide-select-hint" data-testid="deliver-select-hint">
                {resolution.matchedWorkspaceSessionCount >= 2
                  ? `检测到 ${resolution.matchedWorkspaceSessionCount} 个当前工作区活跃会话，请明确选择一个目标。`
                  : '未找到唯一匹配的当前工作区会话，请手动选择一个目标会话或 Bot。'}
              </div>
            )}

            <div className="deliver-section">
              <div className="drawer-section-heading">
                活跃 Agent 会话 ({resolution.orderedSessions.length})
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
                              已配对会话
                            </span>
                          )}
                          {!isPaired && s.matchesWorkspace && (
                            <span
                              className="chip-success"
                              data-testid="badge-workspace-session"
                            >
                              当前工作区会话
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
                Orca Bots ({targets?.bots.length ?? 0})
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
                          <span className="chip-amber">已暂停</span>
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
                              主会话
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
                              新专题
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
              <div className="drawer-section-heading">附加说明（可选）</div>
              <input
                type="text"
                className="text-input full"
                placeholder="例如：请按以下评审意见逐项修复并补单测"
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
                    ? '投递正文预览（已配对：自动附导读同步指令）'
                    : 'Markdown 预览（去重仅含待发送）'}
                </span>
              </button>
              {previewOpen && (
                <pre className="preview-box" data-testid="notes-preview">
                  {formattedDeliverPreview || '当前没有待发送的备注。'}
                </pre>
              )}
            </div>
          </div>

          <div className="right-drawer-footer">
            <button
              type="button"
              className="btn btn-xs"
              disabled={!formattedCopyText}
              onClick={() => onCopyFormatted(formattedCopyText)}
              data-testid="deliver-copy-feedback-btn"
            >
              <Copy size={12} />
              复制备注
            </button>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={!selectedTarget || unsent.length === 0 || sending}
              onClick={handleDeliver}
              data-testid="confirm-deliver-btn"
            >
              <Send size={12} />
              {deliverBtnLabel}
            </button>
          </div>
        </>
      )}
    </aside>
  );
};
