import { X } from 'lucide-react';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  formatReviewNotes,
  getUnsentComments,
  isGlobalComment,
} from '../../../shared/commentFormat.js';
import { buildGuideSyncFooter } from '../../../shared/guideFormat.js';
import { isTargetKeyStillValid, resolveDefaultTarget } from '../../../shared/targetResolution.js';
import type {
  DiffScope,
  OrcaTargetsResponse,
  ReconciledReviewGuide,
  ReviewComment,
  WorkspaceTopology,
} from '../../../shared/types.js';
import { fetchOrcaTargets } from '../../api.js';
import type { CommentIntentTag } from '../../commentTags.js';
import type {
  DeliverPendingCommentsParams,
  DeliverPendingCommentsResult,
} from '../../store/reviewStore.js';
import { DeliverTab } from './DeliverTab.js';
import { NotesListTab } from './NotesListTab.js';
import type { RightDrawerTab } from './types.js';

export type { RightDrawerTab } from './types.js';

interface RightDrawerProps {
  resizeHandle: React.ReactNode;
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
  onDeliver: (params: DeliverPendingCommentsParams) => Promise<DeliverPendingCommentsResult>;
}

export const RightDrawer: React.FC<RightDrawerProps> = ({
  resizeHandle,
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
  onDeliver,
}) => {
  const { t } = useTranslation();

  const [targets, setTargets] = useState<OrcaTargetsResponse | null>(null);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [selectedKey, setSelectedKey] = useState('');
  const [botChatModes, setBotChatModes] = useState<Record<string, 'home' | 'new'>>({});
  const [headerNote, setHeaderNote] = useState('');
  const [includeGuideSync, setIncludeGuideSync] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Persisted draft state across drawer tab switches / reopen (reset on workspace switch)
  const [globalComposerOpen, setGlobalComposerOpen] = useState(false);
  const [globalTag, setGlobalTag] = useState<CommentIntentTag>('');
  const [globalBody, setGlobalBody] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTag, setEditTag] = useState<CommentIntentTag>('');
  const [editBody, setEditBody] = useState('');

  const loadSeqRef = useRef(0);
  const fetchedWsRef = useRef<string | null>(null);
  const userOverriddenRef = useRef(false);

  const effectiveOrcaAvailable =
    orcaAvailable !== false && (targets ? targets.orcaAvailable : true);

  const unsent = useMemo(() => getUnsentComments(comments), [comments]);

  const formattedCopyText = useMemo(
    () =>
      formatReviewNotes(unsent, {
        isMultiRepo: topology.mode === 'multi-repo',
        workspaceName: topology.displayName,
        headerNote,
      }),
    [unsent, topology.mode, topology.displayName, headerNote],
  );

  const formattedDeliverPreview = useMemo(
    () =>
      formatReviewNotes(unsent, {
        isMultiRepo: topology.mode === 'multi-repo',
        workspaceName: topology.displayName,
        headerNote,
        footerNote: guide ? buildGuideSyncFooter(wsPath, scope, cliBin) : undefined,
      }),
    [unsent, topology.mode, topology.displayName, headerNote, guide, wsPath, scope, cliBin],
  );

  const formattedAgentExport = useMemo(
    () =>
      formatReviewNotes(unsent, {
        isMultiRepo: topology.mode === 'multi-repo',
        workspaceName: topology.displayName,
        headerNote,
        footerNote:
          guide && includeGuideSync ? buildGuideSyncFooter(wsPath, scope, cliBin) : undefined,
      }),
    [
      unsent,
      topology.mode,
      topology.displayName,
      headerNote,
      guide,
      includeGuideSync,
      wsPath,
      scope,
      cliBin,
    ],
  );

  const ownerSessionId = guide?.ownerSessionId ?? null;
  const resolution = useMemo(
    () => resolveDefaultTarget(targets, ownerSessionId),
    [targets, ownerSessionId],
  );

  const sortedComments = useMemo(
    () =>
      [...comments].sort((a, b) => {
        const ag = isGlobalComment(a) ? 0 : 1;
        const bg = isGlobalComment(b) ? 0 : 1;
        if (ag !== bg) return ag - bg;
        const pathCmp = a.prefixedPath.localeCompare(b.prefixedPath);
        if (pathCmp !== 0) return pathCmp;
        if (a.startLine !== b.startLine) return a.startLine - b.startLine;
        return a.createdAt.localeCompare(b.createdAt);
      }),
    [comments],
  );

  const loadTargets = useCallback(
    async (targetWs: string) => {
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
    },
    [t],
  );

  useEffect(() => {
    loadSeqRef.current += 1;
    fetchedWsRef.current = null;
    userOverriddenRef.current = false;
    setTargets(null);
    setSelectedKey('');
    setError(null);
    setLoadingTargets(false);
    setGlobalComposerOpen(false);
    setGlobalTag('');
    setGlobalBody('');
    setEditingId(null);
    setEditTag('');
    setEditBody('');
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
            {t('drawer.tabComments', {
              count: comments.filter((comment) => comment.status !== 'resolved').length,
            })}
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'deliver'}
            className={`vs-drawer-tab ${activeTab === 'deliver' ? 'active' : ''}`}
            onClick={() => onChangeTab('deliver')}
            data-testid="drawer-tab-deliver"
          >
            {effectiveOrcaAvailable ? t('drawer.tabSendOrca') : t('drawer.tabSendAgent')}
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
        <NotesListTab
          key={wsPath + ':' + scope}
          sortedComments={sortedComments}
          unsentCount={unsent.length}
          formattedCopyText={formattedCopyText}
          globalComposerOpen={globalComposerOpen}
          globalTag={globalTag}
          globalBody={globalBody}
          editingId={editingId}
          editTag={editTag}
          editBody={editBody}
          onSetGlobalComposerOpen={setGlobalComposerOpen}
          onSetGlobalTag={setGlobalTag}
          onSetGlobalBody={setGlobalBody}
          onSetEditingId={setEditingId}
          onSetEditTag={setEditTag}
          onSetEditBody={setEditBody}
          onJumpToComment={onJumpToComment}
          onCreateGlobalComment={onCreateGlobalComment}
          onEditComment={onEditComment}
          onDeleteComment={onDeleteComment}
          onCopyFormatted={onCopyFormatted}
          onGoToDeliver={() => onChangeTab('deliver')}
        />
      ) : (
        <DeliverTab
          wsPath={wsPath}
          scope={scope}
          guide={guide}
          effectiveOrcaAvailable={effectiveOrcaAvailable}
          unsent={unsent}
          headerNote={headerNote}
          onChangeHeaderNote={setHeaderNote}
          includeGuideSync={includeGuideSync}
          onToggleGuideSync={() => setIncludeGuideSync((v) => !v)}
          formattedCopyText={formattedCopyText}
          formattedAgentExport={formattedAgentExport}
          formattedDeliverPreview={formattedDeliverPreview}
          targets={targets}
          loadingTargets={loadingTargets}
          resolution={resolution}
          selectedKey={selectedKey}
          botChatModes={botChatModes}
          error={error}
          onError={setError}
          onManualSelect={(key) => {
            userOverriddenRef.current = true;
            setSelectedKey(key);
          }}
          onChangeBotChatMode={(botName, mode) =>
            setBotChatModes((prev) => ({ ...prev, [botName]: mode }))
          }
          onRefreshTargets={() => {
            fetchedWsRef.current = wsPath;
            void loadTargets(wsPath);
          }}
          onCopyFormatted={onCopyFormatted}
          onDeliver={onDeliver}
          onDoneDeliver={() => onChangeTab('comments')}
        />
      )}
      {resizeHandle}
    </aside>
  );
};
