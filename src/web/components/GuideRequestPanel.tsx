import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Bot,
  CheckCircle2,
  Copy,
  RefreshCw,
  Send,
  Terminal,
} from 'lucide-react';
import {
  buildGuideBriefCommand,
  buildGuideRequestInstruction,
} from '../../shared/guideFormat.js';
import {
  isTargetKeyStillValid,
  resolveDefaultTarget,
} from '../../shared/targetResolution.js';
import type { DiffScope, OrcaTargetsResponse } from '../../shared/types.js';
import { fetchOrcaTargets, requestReviewGuide } from '../api.js';

interface GuideRequestPanelProps {
  workspaceRoot: string;
  scope: DiffScope;
  ownerSessionId?: string | null;
  orcaAvailable?: boolean;
  cliBin?: string;
  variant: 'empty' | 'stale';
  disabled?: boolean;
  onCopyText: (text: string) => void;
  onRefresh: () => void;
}

export const GuideRequestPanel: React.FC<GuideRequestPanelProps> = ({
  workspaceRoot,
  scope,
  ownerSessionId = null,
  orcaAvailable = true,
  cliBin,
  variant,
  disabled = false,
  onCopyText,
  onRefresh,
}) => {
  const [targets, setTargets] = useState<OrcaTargetsResponse | null>(null);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [selectedKey, setSelectedKey] = useState('');
  const [botChatModes, setBotChatModes] = useState<Record<string, 'home' | 'new'>>({});
  const [sending, setSending] = useState(false);
  const [notifiedLabel, setNotifiedLabel] = useState<string | null>(null);
  const [copiedPrompt, setCopiedPrompt] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const userOverriddenRef = useRef(false);
  const briefCommand = buildGuideBriefCommand(workspaceRoot, scope, cliBin);
  const requestPrompt = buildGuideRequestInstruction(workspaceRoot, scope, cliBin);

  const effectiveOrcaAvailable =
    orcaAvailable !== false && (targets ? targets.orcaAvailable : true);

  const resolution = useMemo(
    () => resolveDefaultTarget(targets, ownerSessionId),
    [targets, ownerSessionId],
  );

  const loadTargets = async (targetWs: string, signal?: { cancelled: boolean }) => {
    setLoadingTargets(true);
    setError(null);
    try {
      const res = await fetchOrcaTargets(targetWs);
      if (signal?.cancelled) return;
      setTargets(res);
    } catch (err) {
      if (signal?.cancelled) return;
      setError(err instanceof Error ? err.message : '加载 Orca 会话与 Bot 失败');
    } finally {
      if (!signal?.cancelled) {
        setLoadingTargets(false);
      }
    }
  };

  useEffect(() => {
    const signal = { cancelled: false };
    userOverriddenRef.current = false;
    setTargets(null);
    setSelectedKey('');
    setNotifiedLabel(null);
    setCopiedPrompt(false);
    setError(null);
    if (orcaAvailable !== false) {
      void loadTargets(workspaceRoot, signal);
    }
    return () => {
      signal.cancelled = true;
    };
  }, [workspaceRoot, scope, orcaAvailable]);

  useEffect(() => {
    userOverriddenRef.current = false;
  }, [ownerSessionId]);

  useEffect(() => {
    if (!targets) return;
    if (userOverriddenRef.current && isTargetKeyStillValid(targets, selectedKey)) {
      return;
    }
    userOverriddenRef.current = false;
    setSelectedKey(resolution.selectedKey);
  }, [targets, resolution, selectedKey]);

  const handleManualSelect = (key: string) => {
    userOverriddenRef.current = true;
    setSelectedKey(key);
  };

  const resolvedSelection = React.useMemo(() => {
    if (!targets || !selectedKey) return null;
    if (selectedKey.startsWith('session:')) {
      const id = selectedKey.slice('session:'.length);
      const s = targets.sessions.find((item) => item.orcaSessionId === id);
      if (!s) return null;
      return {
        targetType: 'session' as const,
        targetId: s.orcaSessionId,
        label: `${s.agent} · ${s.title}`,
      };
    }
    if (selectedKey.startsWith('bot:')) {
      const name = selectedKey.slice('bot:'.length);
      const b = targets.bots.find((item) => item.name === name);
      if (!b || b.paused) return null;
      const chatMode = botChatModes[b.name] ?? 'home';
      return {
        targetType: 'bot' as const,
        targetId: b.name,
        chatMode,
        label:
          chatMode === 'new' ? `bot:${b.name} (新专题)` : `bot:${b.name} (主会话)`,
      };
    }
    return null;
  }, [targets, selectedKey, botChatModes]);

  const handleRequestGuide = async () => {
    if (!resolvedSelection || sending || disabled) return;
    setSending(true);
    setError(null);
    setNotifiedLabel(null);
    try {
      const res = await requestReviewGuide({
        workspace: workspaceRoot,
        scope,
        targetType: resolvedSelection.targetType,
        targetId: resolvedSelection.targetId,
        chatMode:
          resolvedSelection.targetType === 'bot'
            ? resolvedSelection.chatMode
            : undefined,
      });
      setNotifiedLabel(res.targetLabel);
    } catch (err) {
      setError(err instanceof Error ? err.message : '发送导读请求失败');
    } finally {
      setSending(false);
    }
  };

  const handleCopyPrompt = () => {
    onCopyText(requestPrompt);
    setCopiedPrompt(true);
  };

  const actionText =
    variant === 'stale' ? '通知 Orca 会话更新导读' : '通知 Orca 会话生成导读';

  const copyPromptLabel =
    variant === 'stale' ? '一键复制导读更新提示词' : '一键复制导读生成提示词';

  return (
    <div
      className={`guide-request-panel ${variant}`}
      data-testid={`guide-request-panel-${variant}`}
    >
      {!effectiveOrcaAvailable ? (
        <div className="guide-request-section" data-testid="guide-generic-agent-panel">
          {copiedPrompt && (
            <div
              className="alert-box success guide-notified-box"
              data-testid="guide-prompt-copied-status"
            >
              <div className="guide-notified-text">
                <CheckCircle2 size={14} />
                <span>已复制提示词，粘贴给你的 Coding Agent 即可生成导读</span>
              </div>
              <button
                type="button"
                className="btn btn-xs"
                onClick={onRefresh}
              >
                <RefreshCw size={11} />
                刷新 (R)
              </button>
            </div>
          )}

          <div className="guide-request-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={disabled}
              onClick={handleCopyPrompt}
              data-testid="copy-guide-prompt-btn"
            >
              <Copy size={13} />
              <span>{copyPromptLabel}</span>
            </button>
            <span className="guide-select-hint">
              适用于 Claude Code、Codex、Cursor、Antigravity 等任意 Coding Agent
            </span>
          </div>
        </div>
      ) : (
        <div className="guide-request-section">
          <div className="guide-request-header">
            <span className="drawer-section-heading">选择目标 Orca 会话或 Bot</span>
            <button
              type="button"
              className="micro-icon-btn"
              onClick={() => void loadTargets(workspaceRoot)}
              disabled={loadingTargets}
              title="刷新 Orca 会话列表"
            >
              <RefreshCw size={12} className={loadingTargets ? 'spin' : ''} />
            </button>
          </div>

          {error && <div className="alert-box danger">{error}</div>}

          {notifiedLabel && (
            <div className="alert-box success guide-notified-box" data-testid="guide-notified-status">
              <div className="guide-notified-text">
                <CheckCircle2 size={14} />
                <span>已通知对应会话（{notifiedLabel}），写入完成后按 R 刷新</span>
              </div>
              <button
                type="button"
                className="btn btn-xs"
                onClick={onRefresh}
              >
                <RefreshCw size={11} />
                刷新 (R)
              </button>
            </div>
          )}

          {targets?.orcaAvailable && resolution.pairedSessionOffline && (
            <div className="alert-box amber" data-testid="guide-paired-offline-alert">
              原配对会话已结束，已自动降级匹配可用目标。
            </div>
          )}

          {targets && targets.orcaAvailable && (
            <div className="guide-target-columns">
              <div className="guide-target-col">
                <div className="guide-target-col-title">
                  活跃会话 ({resolution.orderedSessions.length})
                </div>
                <div className="target-list guide-target-list">
                  {resolution.orderedSessions.length === 0 ? (
                    <div className="guide-target-empty">暂无活跃会话</div>
                  ) : (
                    resolution.orderedSessions.slice(0, 8).map((s) => {
                      const key = `session:${s.orcaSessionId}`;
                      const isSelected = selectedKey === key;
                      const isPaired = resolution.pairedSessionId === s.orcaSessionId;
                      return (
                        <button
                          key={key}
                          type="button"
                          className={`target-card ${isSelected ? 'selected' : ''}`}
                          onClick={() => handleManualSelect(key)}
                          data-testid={`guide-target-session-${s.orcaSessionId}`}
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
                                  data-testid="guide-badge-paired-session"
                                >
                                  已配对会话
                                </span>
                              )}
                              {!isPaired && s.matchesWorkspace && (
                                <span className="chip-success">当前工作区会话</span>
                              )}
                              <span className="chip-subtle">{s.agent}</span>
                            </span>
                          </div>
                          <span className="target-card-sub">
                            {s.workspace || s.repo || s.orcaSessionId.slice(0, 12)}
                          </span>
                        </button>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="guide-target-col">
                <div className="guide-target-col-title">
                  Orca Bots ({targets.bots.length})
                </div>
                <div className="target-list guide-target-list">
                  {targets.bots.length === 0 ? (
                    <div className="guide-target-empty">暂无可用 Bot</div>
                  ) : (
                    targets.bots.map((b) => {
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
                          data-testid={`guide-target-bot-${b.name}`}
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
                    })
                  )}
                </div>
              </div>
            </div>
          )}

          <div className="guide-request-actions">
            <button
              type="button"
              className="btn btn-primary"
              disabled={!resolvedSelection || sending || disabled}
              onClick={() => void handleRequestGuide()}
              data-testid="request-guide-submit-btn"
            >
              <Send size={13} />
              <span>{sending ? '正在通知会话...' : actionText}</span>
            </button>
            {!resolvedSelection && targets?.orcaAvailable && (
              <span className="guide-select-hint" data-testid="guide-select-hint">
                {resolution.matchedWorkspaceSessionCount >= 2
                  ? `检测到 ${resolution.matchedWorkspaceSessionCount} 个当前工作区活跃会话，请明确选择一个目标`
                  : '请先在上方选择一个目标会话或 Bot'}
              </span>
            )}
          </div>
        </div>
      )}

      <div className="guide-cli-box">
        <div className="guide-cli-header">
          <span className="drawer-section-heading">CLI 命令（单源写入）</span>
          <button
            type="button"
            className="btn btn-xs"
            onClick={() => onCopyText(briefCommand)}
            data-testid="copy-guide-brief-cmd-btn"
          >
            <Copy size={11} />
            复制命令
          </button>
        </div>
        <pre className="guide-cli-code" data-testid="guide-brief-cmd">
          {briefCommand}
        </pre>
      </div>
    </div>
  );
};
