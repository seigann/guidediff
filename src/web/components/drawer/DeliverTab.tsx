import { Bot, ChevronDown, ChevronRight, Copy, RefreshCw, Send, Terminal } from 'lucide-react';
import type React from 'react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TargetResolutionResult } from '../../../shared/targetResolution.js';
import type {
  DeliveryTargetRequest,
  DiffScope,
  OrcaTargetsResponse,
  ReconciledReviewGuide,
  ReviewComment,
} from '../../../shared/types.js';
import {
  type DeliverPendingCommentsParams,
  type DeliverPendingCommentsResult,
  makeDeliveryKey,
  useReviewStore,
} from '../../store/reviewStore.js';

interface DeliverTabProps {
  wsPath: string;
  scope: DiffScope;
  guide: ReconciledReviewGuide | null;
  effectiveOrcaAvailable: boolean;
  unsent: ReviewComment[];
  headerNote: string;
  onChangeHeaderNote: (value: string) => void;
  includeGuideSync: boolean;
  onToggleGuideSync: () => void;
  formattedCopyText: string;
  formattedAgentExport: string;
  formattedDeliverPreview: string;
  targets: OrcaTargetsResponse | null;
  loadingTargets: boolean;
  resolution: TargetResolutionResult;
  selectedKey: string;
  botChatModes: Record<string, 'home' | 'new'>;
  error: string | null;
  onError: (msg: string | null) => void;
  onManualSelect: (key: string) => void;
  onChangeBotChatMode: (botName: string, mode: 'home' | 'new') => void;
  onRefreshTargets: () => void;
  onCopyFormatted: (text: string) => void;
  onDeliver: (params: DeliverPendingCommentsParams) => Promise<DeliverPendingCommentsResult>;
  onDoneDeliver: () => void;
}

export const DeliverTab: React.FC<DeliverTabProps> = ({
  wsPath,
  scope,
  guide,
  effectiveOrcaAvailable,
  unsent,
  headerNote,
  onChangeHeaderNote,
  includeGuideSync,
  onToggleGuideSync,
  formattedCopyText,
  formattedAgentExport,
  formattedDeliverPreview,
  targets,
  loadingTargets,
  resolution,
  selectedKey,
  botChatModes,
  error,
  onError,
  onManualSelect,
  onChangeBotChatMode,
  onRefreshTargets,
  onCopyFormatted,
  onDeliver,
  onDoneDeliver,
}) => {
  const { t } = useTranslation();
  const [previewOpen, setPreviewOpen] = useState(true);
  const deliveryKey = makeDeliveryKey(wsPath, scope);
  const sending = useReviewStore((s) => Boolean(s.deliveringKeys[deliveryKey]));

  if (!effectiveOrcaAvailable) {
    return (
      <>
        <div className="vs-drawer-body" data-testid="agent-export-panel">
          <div className="deliver-toolbar">
            <span className="drawer-section-heading">
              {t('drawer.exportHeading', { count: unsent.length })}
            </span>
          </div>

          <div className="deliver-section">
            <div className="drawer-section-heading">{t('drawer.headerNoteHeading')}</div>
            <input
              type="text"
              className="text-input full"
              placeholder={t('drawer.headerNotePlaceholder')}
              value={headerNote}
              onChange={(e) => onChangeHeaderNote(e.target.value)}
            />
          </div>

          {guide && (
            <div className="deliver-sync-toggle" data-testid="guide-sync-toggle-row">
              <span className="deliver-sync-toggle-label">
                {t('drawer.includeSyncPrefix')} <code className="vs-code">[guidediff-pair]</code>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={includeGuideSync}
                className={`toggle-switch ${includeGuideSync ? 'on' : ''}`}
                onClick={onToggleGuideSync}
                data-testid="toggle-guide-sync-footer"
              />
            </div>
          )}

          <div className="deliver-section">
            <div className="drawer-section-heading">{t('drawer.previewHeading')}</div>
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
    );
  }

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

  const handleDeliver = async () => {
    if (!selectedTarget || unsent.length === 0 || sending) return;
    onError(null);
    const result = await onDeliver({
      ws: wsPath,
      scope,
      target: selectedTarget,
      commentIds: unsent.map((c) => c.id),
      expectedVersions: Object.fromEntries(unsent.map((c) => [c.id, c.updatedAt])),
      headerNote: headerNote.trim() || undefined,
    });
    if (result.skipped) return;
    if (result.ok) {
      if (!result.stale) {
        onDoneDeliver();
      }
      return;
    }
    if (!result.stale) {
      onError(result.error ?? t('drawer.sendFailed'));
    }
  };

  const deliverBtnLabel = sending
    ? t('drawer.sending')
    : selectedTarget?.type === 'session'
      ? t('drawer.sendToOrca', { count: unsent.length })
      : selectedTarget?.type === 'bot'
        ? t('drawer.sendToBot', { count: unsent.length })
        : t('drawer.selectTargetToSend');

  return (
    <>
      <div className="vs-drawer-body">
        <div className="deliver-toolbar">
          <span className="drawer-section-heading">
            {t('drawer.deliverTargetsHeading', { count: unsent.length })}
          </span>
          <button
            type="button"
            className="vs-icon-btn"
            onClick={onRefreshTargets}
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
          <div className="alert-box amber" data-testid="paired-session-offline-alert">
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
                  onClick={() => onManualSelect(key)}
                  data-testid={`deliver-target-session-${s.orcaSessionId}`}
                >
                  <div className="target-card-top">
                    <span className="target-card-title">
                      {s.kind === 'terminal' && <Terminal size={11} />}
                      {s.title}
                    </span>
                    <span className="target-card-badges">
                      {isPaired && (
                        <span className="chip-accent" data-testid="badge-paired-session">
                          {t('drawer.pairedBadge')}
                        </span>
                      )}
                      {!isPaired && s.matchesWorkspace && (
                        <span className="chip-success" data-testid="badge-workspace-session">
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
                    if (!b.paused) onManualSelect(key);
                  }}
                  onKeyDown={(e) => {
                    if (!b.paused && (e.key === 'Enter' || e.key === ' ')) {
                      e.preventDefault();
                      onManualSelect(key);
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
                      <div className="mini-segmented" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className={`mini-seg-btn ${mode === 'home' ? 'active' : ''}`}
                          onClick={() => {
                            onChangeBotChatMode(b.name, 'home');
                            onManualSelect(key);
                          }}
                        >
                          {t('drawer.botHomeChat')}
                        </button>
                        <button
                          type="button"
                          className={`mini-seg-btn ${mode === 'new' ? 'active' : ''}`}
                          onClick={() => {
                            onChangeBotChatMode(b.name, 'new');
                            onManualSelect(key);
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
          <div className="drawer-section-heading">{t('drawer.headerNoteHeading')}</div>
          <input
            type="text"
            className="text-input full"
            placeholder={t('drawer.headerNotePlaceholder')}
            value={headerNote}
            onChange={(e) => onChangeHeaderNote(e.target.value)}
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
              {guide ? t('drawer.previewTogglePaired') : t('drawer.previewToggleDefault')}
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
  );
};
