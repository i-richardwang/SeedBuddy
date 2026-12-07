import {
  Ban,
  Download,
  History,
  Lock,
  LockOpen,
  Save,
  Undo2,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  type PendingSuggestion,
  type Review,
  sourceInstances,
} from "../../domain/annotation/readings";
import type { AnnotationInstance } from "../../domain/annotation/schema";
import type { DishCircle, DishState } from "../../domain/images/coverage";
import { tally } from "../../domain/models/classes";
import type { Model } from "../../domain/models/schema";
import { rejectScan } from "../../functions/changesets";
import { canonicalJson } from "../../lib/json/canonical";
import { m } from "../../paraglide/messages";
import { PageMenu } from "../../ui/ActionsMenu";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { DescriptionsSkeleton } from "../../ui/kit/Descriptions";
import type { DropdownItem } from "../../ui/kit/DropdownMenu";
import { Flexbox } from "../../ui/kit/Flex";
import { Form } from "../../ui/kit/Form";
import { confirmModal } from "../../ui/kit/Modal";
import { useIsCompact } from "../../ui/kit/mediaQuery";
import { StatisticHeroSkeleton } from "../../ui/kit/Statistic";
import { Status } from "../../ui/kit/Status";
import { Switch } from "../../ui/kit/Switch";
import { Tag } from "../../ui/kit/Tag";
import { ToolbarButton, ToolbarSeparator } from "../../ui/kit/Toolbar";
import { Tooltip } from "../../ui/kit/Tooltip";
import { formatCount } from "../../ui/numbers";
import { ShellActions } from "../../ui/shell/Shell";
import {
  useRevealWorkbenchImage,
  Workbench,
  WorkbenchAlert,
  WorkbenchInspector,
  WorkbenchSection,
  WorkbenchSectionSkeleton,
  WorkbenchSkeleton,
  WorkbenchStatus,
  WorkbenchToolbar,
} from "../../ui/shell/Workbench";
import {
  ImageViewport,
  type ViewportFocus,
} from "../../ui/viewport/ImageViewport";
import { UnclearSection, UnclearTag } from "../images/unclear";
import {
  ChecksLayer,
  DetectionLayer,
  EditableBoxLayer,
  SuggestionLayer,
} from "./box-layers";
import { DishControls, DishLayer } from "./DishFraming";
import { HoldBeforeButton } from "./HoldBeforeButton";
import { ChecksSection, CountsSection, DetailsSection } from "./inspector";
import {
  usePeekKey,
  useReviewKeys,
  useSaveKey,
  useWorkbenchKeys,
} from "./keys";
import { standingStatus } from "./labels";
import type { LayerKey } from "./layers";
import { useEditLocked } from "./lock";
import { RevisionHistory } from "./RevisionHistory";
import { SuggestionReview, suggestionRegion } from "./SuggestionReview";
import { useImageSession } from "./session";
import { EditTools, LayerControls } from "./tools";
import type { ImageWorkbenchContext } from "./types";

interface ImageSubjectProps {
  model: Model;
  review: Review;
  unclear: boolean;
  dish: DishState;
  onNext?: () => unknown;
  stepping?: boolean;
  compareDetection?: boolean;
  context?: ImageWorkbenchContext;
}

export function ImageWorkbench({
  title,
  ...subject
}: ImageSubjectProps & { title: string }) {
  return (
    <Workbench title={title}>
      {subject.context?.steps}
      <ImageSubject
        key={`${subject.model.id}:${subject.review.ref.digest}`}
        {...subject}
      />
    </Workbench>
  );
}

export function ImageWorkbenchSkeleton({
  actions,
  facts = 0,
  sections,
}: {
  actions?: ReactNode;
  facts?: number;
  sections?: ReactNode;
}) {
  return (
    <WorkbenchSkeleton actions={actions}>
      <WorkbenchSection>
        <StatisticHeroSkeleton size="compact" />
        <DescriptionsSkeleton justified rows={2} />
      </WorkbenchSection>
      {sections}
      <WorkbenchSectionSkeleton>
        <DescriptionsSkeleton rows={facts + 1} />
      </WorkbenchSectionSkeleton>
    </WorkbenchSkeleton>
  );
}

const NOTHING_DRAWN: ReadonlySet<LayerKey> = new Set();

const BOXES_ONLY = new Set<LayerKey>(["boxes"]);
export function ImageSubject({
  model,
  review,
  unclear,
  dish,
  onNext,
  stepping = false,
  compareDetection = false,
  context = {},
}: ImageSubjectProps) {
  const [layers, setLayers] = useState<ReadonlySet<LayerKey>>(
    () => new Set(["boxes", "checks", "dish"]),
  );
  const [detecting, setDetecting] = useState(compareDetection);
  const [requestedDetection, setRequestedDetection] =
    useState(compareDetection);
  if (requestedDetection !== compareDetection) {
    setRequestedDetection(compareDetection);
    setDetecting(compareDetection);
  }
  const [circle, setCircle] = useState<DishCircle | null>(null);
  const [history, setHistory] = useState(false);
  const [preview, setPreview] = useState<{
    id: string;
    instances: AnnotationInstance[];
  } | null>(null);
  const closeHistory = () => {
    setHistory(false);
    setPreview(null);
  };
  const [before, setBefore] = useState(false);
  const [visit, setVisit] = useState<{ id: string; count: number } | null>(
    null,
  );
  const confirmDestructive = useConfirmDestructive();
  const compact = useIsCompact();
  const decision = useAsyncAction();
  const [savingMode, setSavingMode] = useState<"draft" | "confirm" | null>(
    null,
  );
  const peeking = usePeekKey();
  const drawn = peeking ? NOTHING_DRAWN : layers;
  const scan = review.pendingScan;
  const redraw = Boolean(scan && !scan.initial);
  const [comparing, setComparing] = useState(false);
  const extraPatches = review.pendingAi.filter((row) => !row.fullScan);
  const pending = review.pendingAi.length > 0 || review.pendingScan !== null;
  const [locked, setEditLocked] = useEditLocked(!pending && review.complete);
  const focused = !scan
    ? review.pendingAi.find((row) => row.id === visit?.id)
    : undefined;
  const focusedBeforeIds =
    !scan && focused && focused.delta.before.length > 0
      ? new Set(focused.delta.before.map((box) => box.id))
      : undefined;
  const session = useImageSession({
    review,
    model,
    locked: locked || circle !== null || history || (redraw && comparing),
    reviewing: !!focused,
  });
  const { standing, saving, instances } = session;
  const busy = saving || decision.busy;
  const scanDraft = Boolean(scan && session.origin === "pending");
  const scanMissing = Boolean(scanDraft && scan?.instances === null);
  const redrawDraft = scanDraft && redraw;
  useReviewKeys({ before: redrawDraft && !history ? setComparing : undefined });
  const compare = redrawDraft && comparing;
  const shownInstances =
    preview?.instances ??
    (compare ? (review.annotation?.instances ?? []) : instances);
  const showingBefore = before && !!focused;
  const revealImage = useRevealWorkbenchImage();
  const drawnBoxes = new Map(
    instances.map((box) => [box.id, canonicalJson(box)]),
  );
  const checks = scanDraft
    ? review.pendingAi.flatMap((row) => {
        if (
          row.changesetId !== scan?.changesetId ||
          !(row.op.uncertain || row.op.type === "flag")
        )
          return [];
        if (
          row.delta.after.length &&
          !row.delta.after.some(
            (box) => drawnBoxes.get(box.id) === canonicalJson(box),
          )
        )
          return [];
        const bbox = suggestionRegion(row);
        return bbox ? [{ id: row.id, bbox, reason: row.op.reason }] : [];
      })
    : [];
  const checkAt = checks.findIndex((box) => box.id === visit?.id);
  const region = focused ? suggestionRegion(focused) : checks[checkAt]?.bbox;
  const focus: ViewportFocus | null =
    region && visit ? { key: String(visit.count), region } : null;
  const visitBox = (id?: string) => {
    setBefore(false);
    setVisit((previous) =>
      id ? { id, count: (previous?.count ?? 0) + 1 } : null,
    );
  };
  const focusOp = (item?: PendingSuggestion) => {
    session.setSelectedId(null);
    visitBox(item?.id);
    if (item) revealImage();
  };
  const stepCheck = (index: number) => {
    visitBox(checks[(index + checks.length) % checks.length]?.id);
    revealImage();
  };

  const dirty = standing === "edited";
  const ready = !circle && !history && !busy && !session.conflict && !compare;
  const unverified = !review.complete;
  const status = standingStatus(standing);
  const detections = sourceInstances(review, "detection");
  const confirm = async (complete?: true) => {
    setSavingMode(complete ? "confirm" : "draft");
    try {
      const result = await session.confirm(complete);
      if (result.status !== "saved") return;
      if (
        complete &&
        context.queue &&
        !result.remaining &&
        !result.hasPendingScan
      )
        await onNext?.();
    } finally {
      setSavingMode(null);
    }
  };
  const save = () => confirm();
  const saveDraft = () => {
    if (!scanDraft) {
      void save();
      return;
    }
    confirmModal({
      title: m.annotation_save_draft(),
      content: m.ai_scan_draft_conversion(),
      okText: m.annotation_save_draft(),
      onOk: () => save(),
    });
  };
  const confirmWhole = () => confirm(true);
  const rejectWholeScan = () =>
    confirmDestructive({
      title: redraw ? m.ai_reject_redraw() : m.ai_reject_scan(),
      content: dirty
        ? m.annotation_discard_description()
        : m.ai_reject_scan_description(),
      confirmLabel: redraw ? m.ai_reject_redraw() : m.ai_reject_scan(),
      failure: m.ai_decision_failed(),
      onConfirm: async () => {
        if (!review.pendingScan) return;
        const result = await rejectScan({
          data: {
            ref: review.ref,
            changesetId: review.pendingScan.changesetId,
            expectedRevisionId: review.revisionId,
          },
        });
        session.discard();
        visitBox();
        if (!result.remaining && !result.hasPendingScan && context.queue)
          await onNext?.();
      },
    });
  const loadDetections = () => {
    if (!ready || locked || !detections) return;
    if (!review.annotation && !scan && !dirty) {
      session.loadDetection(detections);
      return;
    }
    confirmDestructive({
      title: m.annotation_load_detection(),
      content: m.annotation_load_detection_description(),
      confirmLabel: m.annotation_load_detection(),
      failure: m.annotation_not_saved(),
      onConfirm: () => {
        session.loadDetection(detections);
      },
      invalidate: false,
    });
  };
  const needsConfirm = unverified || scanDraft;
  const needsSave = !needsConfirm && dirty;
  const isCommitAction = needsConfirm || needsSave;
  const primary = needsConfirm
    ? confirmWhole
    : needsSave
      ? save
      : !pending
        ? onNext
        : undefined;
  const enabled = ready && !scanMissing;
  const primaryLoading =
    saving &&
    (needsConfirm
      ? savingMode === "confirm"
      : needsSave
        ? savingMode === "draft"
        : false);
  const label = needsConfirm
    ? scanDraft
      ? context.queue && onNext && extraPatches.length === 0
        ? m.ai_confirm_next()
        : m.ai_adopt_confirm()
      : m.annotation_save_confirm()
    : needsSave
      ? m.save_action()
      : m.annotation_next_unreviewed();
  useWorkbenchKeys({
    Enter: enabled && !focused && !needsSave ? primary : undefined,
  });

  useSaveKey(
    enabled && (unverified || dirty || scanDraft) ? saveDraft : undefined,
  );

  const rejectScanLabel = redraw ? m.ai_reject_redraw() : m.ai_reject_scan();

  // Cap floating canvas alerts to at most one prioritized banner.
  const topAlert: ReactNode = session.conflict ? (
    <Alert
      type="warning"
      title={m.annotation_conflict()}
      description={m.annotation_conflict_description()}
      action={
        <Button size="small" onClick={session.conflict.reload}>
          {m.annotation_reload()}
        </Button>
      }
    />
  ) : scanMissing ? (
    <Alert
      type="warning"
      title={m.ai_scan_conflict()}
      action={
        <Button size="small" danger disabled={!ready} onClick={rejectWholeScan}>
          {rejectScanLabel}
        </Button>
      }
    />
  ) : preview || redrawDraft ? (
    <Alert
      type="info"
      title={preview ? m.history_preview_banner() : m.ai_redraw_compare()}
      action={
        preview ? (
          <Button size="small" onClick={() => setPreview(null)}>
            {m.history_preview_exit()}
          </Button>
        ) : (
          <HoldBeforeButton before={compare} onBefore={setComparing} />
        )
      }
    />
  ) : (
    context.alert
  );

  const discardEdits = () =>
    confirmDestructive({
      title: m.annotation_discard_confirm(),
      content: m.annotation_discard_description(),
      confirmLabel: m.annotation_discard(),
      failure: m.annotation_not_discarded(),
      onConfirm: session.discard,
      invalidate: false,
    });
  const canDiscard = standing === "edited";
  const canSaveDraft = needsConfirm && (dirty || scanDraft);
  const canRejectScan = Boolean(scan && !scanMissing);

  // Scan rejection remains available when the inspector is closed.
  const extraItems: DropdownItem[] = [];
  if (compact && canSaveDraft)
    extraItems.push({
      key: "save-draft",
      icon: Save,
      label: m.annotation_save_draft(),
      disabled: !enabled,
      onClick: saveDraft,
    });
  const destructive: DropdownItem[] = [];
  if (compact && canDiscard)
    destructive.push({
      key: "discard",
      icon: Undo2,
      danger: true,
      label: m.annotation_discard_edits(),
      disabled: busy,
      onClick: discardEdits,
    });
  if (canRejectScan)
    destructive.push({
      key: "reject-scan",
      icon: Ban,
      danger: true,
      label: rejectScanLabel,
      disabled: !ready,
      onClick: rejectWholeScan,
    });
  if (extraItems.length > 0 && destructive.length > 0)
    extraItems.push({ type: "divider" });
  extraItems.push(...destructive);

  const discardButton =
    !compact && canDiscard ? (
      <Button
        size="small"
        type="text"
        danger
        disabled={busy}
        onClick={discardEdits}
      >
        {m.annotation_discard_edits()}
      </Button>
    ) : null;

  const saveDraftButton =
    !compact && canSaveDraft ? (
      <Tooltip hotkey="mod+s" placement="bottom">
        <Button
          size="small"
          type="text"
          loading={saving && savingMode === "draft"}
          disabled={!enabled}
          onClick={saveDraft}
        >
          {m.annotation_save_draft()}
        </Button>
      </Tooltip>
    ) : null;

  const hasTopbarWorkflowActions = Boolean(
    context.actions || discardButton || saveDraftButton || primary,
  );
  const menuControls = { disabled: busy, extraItems };
  const menu = context.menu ? (
    context.menu(menuControls)
  ) : extraItems.length > 0 ? (
    <PageMenu
      variant="header"
      disabled={busy}
      label={m.item_actions({ name: review.filename })}
      items={extraItems}
    />
  ) : null;

  return (
    <>
      <WorkbenchStatus>
        <span
          aria-hidden
          className="h-3.5 w-px flex-none bg-border-secondary"
        />
        <Status tone={status.tone}>{status.label()}</Status>
        {unclear ? <UnclearTag /> : null}
      </WorkbenchStatus>
      <ShellActions>
        {context.actions}
        {discardButton}
        {saveDraftButton}
        {primary ? (
          <Tooltip hotkey={needsSave ? "mod+s" : "enter"} placement="bottom">
            <Button
              size="small"
              type={isCommitAction ? "primary" : "default"}
              loading={primaryLoading}
              disabled={!enabled}
              onClick={primary}
            >
              {label}
            </Button>
          </Tooltip>
        ) : null}
        {hasTopbarWorkflowActions ? (
          <span
            aria-hidden
            className="mx-1 h-4 w-px flex-none bg-border-secondary"
          />
        ) : null}
        <ActionIcon
          icon={History}
          size="header"
          pressed={history}
          disabled={busy}
          title={m.annotation_history()}
          tooltipProps={{ placement: "bottom" }}
          onClick={() => {
            if (history) {
              closeHistory();
              return;
            }
            setComparing(false);
            setHistory(true);
          }}
        />
        {menu}
      </ShellActions>
      {history ? (
        <RevisionHistory
          reference={review.ref}
          head={review.revisionId}
          dirty={dirty}
          previewId={preview?.id ?? null}
          onPreview={setPreview}
          onClose={closeHistory}
          onRestore={() => {
            closeHistory();
            visitBox();
          }}
        />
      ) : null}
      {topAlert ? <WorkbenchAlert>{topAlert}</WorkbenchAlert> : null}
      {!history && !circle ? (
        <WorkbenchToolbar label={m.annotation_tools()} inert={busy || compare}>
          {locked ? (
            <ToolbarButton
              render={
                <Button
                  size="small"
                  type="text"
                  icon={LockOpen}
                  aria-label={m.annotation_unlock()}
                  onClick={() => {
                    session.setSelectedId(null);
                    setEditLocked(false);
                  }}
                >
                  {m.annotation_unlock()}
                </Button>
              }
            />
          ) : (
            <>
              <ToolbarButton
                render={
                  <ActionIcon
                    icon={Lock}
                    size="small"
                    title={m.annotation_lock()}
                    tooltipProps={{ placement: "bottom" }}
                    onClick={() => {
                      session.setSelectedId(null);
                      setEditLocked(true);
                    }}
                  />
                }
              />
              <ToolbarSeparator />
              <EditTools
                modelId={model.id}
                classes={model.classes}
                boxClass={session.boxClass}
                onClassChange={session.changeClass}
                history={session.history}
                onUndo={session.undo}
                onRedo={session.redo}
                canDelete={session.selectedId !== null}
                onDelete={session.deleteSelected}
              />
            </>
          )}
        </WorkbenchToolbar>
      ) : null}
      <WorkbenchInspector>
        <CountsSection
          modelId={model.id}
          classes={model.classes}
          title={context.counted ? m.unit_canvas_count() : undefined}
          counted={context.counted ?? model.classes}
          counts={tally(shownInstances)}
        >
          {detections ? (
            <Flexbox gap={8} className="border-t pt-3">
              <Form.Field
                layout="horizontal"
                label={
                  <Tooltip
                    title={m.annotation_compare_detection_count({
                      count: detections.length,
                    })}
                  >
                    <Flexbox as="span" horizontal align="center" gap={8}>
                      <span>{m.annotation_compare_detection()}</span>
                      <Tag size="small">{formatCount(detections.length)}</Tag>
                    </Flexbox>
                  </Tooltip>
                }
              >
                <Switch
                  size="small"
                  checked={detecting}
                  onChange={setDetecting}
                />
              </Form.Field>
              <Tooltip
                title={
                  locked ? m.annotation_load_detection_locked() : undefined
                }
              >
                <Button
                  block
                  size="small"
                  icon={Download}
                  type="default"
                  disabled={!ready || locked}
                  onClick={loadDetections}
                >
                  {m.annotation_load_detection()}
                </Button>
              </Tooltip>
            </Flexbox>
          ) : null}
        </CountsSection>
        {scan && review.validation ? (
          <Alert type="warning" title={m.ai_validation_warning()} />
        ) : null}
        <ChecksSection
          review={review}
          checks={checks.length}
          reason={
            checks[checkAt]?.reason ??
            (checks.length === 1 ? checks[0]?.reason : undefined)
          }
          at={checkAt < 0 ? null : checkAt}
          onStep={stepCheck}
          action={
            canRejectScan ? (
              <Button
                size="small"
                type="text"
                danger
                icon={Ban}
                flush="start"
                className="self-start"
                disabled={!ready}
                onClick={rejectWholeScan}
              >
                {rejectScanLabel}
              </Button>
            ) : undefined
          }
        />
        {scan && extraPatches.length > 0 ? (
          <Alert
            type="info"
            title={m.annotation_queued_patches({
              count: extraPatches.length,
            })}
          />
        ) : null}
        {!scan && pending ? (
          <SuggestionReview
            review={review}
            classes={model.classes}
            focused={focused}
            onFocus={focusOp}
            onSettled={
              context.queue && onNext && !unverified ? onNext : undefined
            }
            before={showingBefore}
            onBefore={setBefore}
            dirty={dirty}
            disabled={saving || history || !!circle || !!session.conflict}
            action={decision}
          />
        ) : null}
        {context.sections}
        {model.area === "dish" && (
          <DishControls
            image={review}
            dish={dish}
            circle={circle}
            onCircle={setCircle}
            disabled={busy || history || !!session.conflict}
          />
        )}
        <UnclearSection digest={review.ref.digest} unclear={unclear} />
        <DetailsSection
          review={review}
          facts={context.facts}
          collapsible={context.detailsCollapsible}
        />
      </WorkbenchInspector>
      <ImageViewport
        image={{
          digest: review.ref.digest,
          width: review.width,
          height: review.height,
        }}
        filename={review.filename}
        focus={focus}
        pending={stepping}
        controls={
          <LayerControls
            available={[
              "boxes",
              "ids",
              ...(scanDraft ? ["checks" as const] : []),
              ...(model.area === "dish" ? ["dish" as const] : []),
            ]}
            layers={layers}
            onLayersChange={setLayers}
          />
        }
      >
        <EditableBoxLayer
          image={review}
          classes={model.classes}
          instances={shownInstances}
          layers={preview || compare ? BOXES_ONLY : drawn}
          panning={
            circle !== null ||
            session.panning ||
            busy ||
            history ||
            compare ||
            locked ||
            showingBefore
          }
          muted={!preview && pending && !scan}
          hiddenIds={
            !preview && !showingBefore && focused?.op.type !== "flag"
              ? focusedBeforeIds
              : undefined
          }
          highlightedIds={
            !preview && showingBefore ? focusedBeforeIds : undefined
          }
          activeClass={session.activeClass}
          selectedId={preview || compare ? null : session.selectedId}
          onSelect={(id) => {
            if (id) visitBox();
            session.setSelectedId(id);
          }}
          onClassChange={session.changeClass}
          onInstancesChange={session.replaceInstances}
        />
        {!preview && !compare && !peeking && detecting && detections ? (
          <DetectionLayer
            image={review}
            classes={model.classes}
            instances={detections}
          />
        ) : null}
        {!preview && !peeking && !scan && drawn.has("boxes") ? (
          <SuggestionLayer
            image={review}
            classes={model.classes}
            rows={review.pendingAi}
            focused={focused?.id}
            hideFocused={showingBefore}
          />
        ) : null}
        {!preview && model.area === "dish" && (circle || drawn.has("dish")) && (
          <DishLayer
            image={review}
            circle={circle ?? dish.circle}
            onChange={circle && !history ? setCircle : undefined}
          />
        )}
        <ChecksLayer
          image={review}
          checks={checks}
          layers={preview || compare ? NOTHING_DRAWN : drawn}
        />
      </ImageViewport>
    </>
  );
}
