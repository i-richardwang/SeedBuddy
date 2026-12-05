import { Download, History, Lock, LockOpen } from "lucide-react";
import { type ReactNode, useState } from "react";

import {
  type PendingSuggestion,
  type Review,
  sourceInstances,
} from "../../domain/annotation/readings";
import type { AnnotationInstance } from "../../domain/annotation/schema";
import { tally } from "../../domain/models/classes";
import type { Model } from "../../domain/models/schema";
import { rejectScan } from "../../functions/changesets";
import { canonicalJson } from "../../lib/json/canonical";
import { m } from "../../paraglide/messages";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import { useAsyncAction } from "../../ui/hooks/useAsyncAction";
import { ActionIcon } from "../../ui/kit/ActionIcon";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
import { DescriptionsSkeleton } from "../../ui/kit/Descriptions";
import { Flexbox } from "../../ui/kit/Flex";
import { Form } from "../../ui/kit/Form";
import { StatisticHeroSkeleton } from "../../ui/kit/Statistic";
import { Status } from "../../ui/kit/Status";
import { Switch } from "../../ui/kit/Switch";
import { ToolbarButton, ToolbarSeparator } from "../../ui/kit/Toolbar";
import { Tooltip } from "../../ui/kit/Tooltip";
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
import { UnclearAlert, UnclearSection } from "../images/unclear";
import {
  ChecksLayer,
  DetectionLayer,
  EditableBoxLayer,
  SuggestionLayer,
} from "./box-layers";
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
import { setEditLocked, useEditLocked } from "./lock";
import { RevisionHistory } from "./RevisionHistory";
import { SuggestionReview, suggestionRegion } from "./SuggestionReview";
import { useImageSession } from "./session";
import { EditTools, LayerControls } from "./tools";
import type { ImageWorkbenchContext } from "./types";

interface ImageSubjectProps {
  model: Model;
  review: Review;
  unclear: boolean;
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
function primaryCommand(confirm: boolean, dirty: boolean, next: boolean) {
  if (confirm) return "confirm";
  if (dirty) return "save";
  if (next) return "next";
}

export function ImageSubject({
  model,
  review,
  unclear,
  onNext,
  stepping = false,
  compareDetection = false,
  context = {},
}: ImageSubjectProps) {
  const [layers, setLayers] = useState<ReadonlySet<LayerKey>>(
    () => new Set(["boxes", "checks"]),
  );
  const [detecting, setDetecting] = useState(compareDetection);
  const [requestedDetection, setRequestedDetection] =
    useState(compareDetection);
  if (requestedDetection !== compareDetection) {
    setRequestedDetection(compareDetection);
    setDetecting(compareDetection);
  }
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
  const decision = useAsyncAction();
  const peeking = usePeekKey();
  const drawn = peeking ? NOTHING_DRAWN : layers;
  const scan = review.pendingScan;
  const redraw = Boolean(scan && !scan.initial);
  const [comparing, setComparing] = useState(false);
  const extraPatches = review.pendingAi.filter((row) => !row.fullScan);
  const pending = review.pendingAi.length > 0 || review.pendingScan !== null;
  const locked = useEditLocked(!pending && review.annotation !== null);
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
    locked: locked || history || (redraw && comparing),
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
  const flagged = new Map(
    review.pendingAi
      .filter(
        (row) =>
          row.changesetId === review.pendingScan?.changesetId &&
          (row.op.type === "flag" || row.op.uncertain),
      )
      .flatMap((row) =>
        row.delta.after.map((box) => [box.id, canonicalJson(box)] as const),
      ),
  );
  const checks = scanDraft
    ? instances.filter(
        (box) =>
          flagged.has(box.id) && flagged.get(box.id) === canonicalJson(box),
      )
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
  const ready = !history && !busy && !session.conflict && !compare;
  const unverified = !review.complete;
  const status = standingStatus(standing);
  const detections = sourceInstances(review, "detection");
  const confirm = async (complete?: true) => {
    const result = await session.confirm(complete);
    if (result.status !== "saved") return;
    if (
      complete &&
      context.queue &&
      !result.remaining &&
      !result.hasPendingScan
    )
      await onNext?.();
  };
  const save = () => confirm();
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
    if (!ready || !detections) return;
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
  const command = primaryCommand(
    unverified || scanDraft,
    dirty,
    !!onNext && !pending,
  );
  const actions = { confirm: confirmWhole, save, next: onNext };
  const primary = command && actions[command];
  const enabled = ready && !scanMissing;
  const label =
    command === "confirm"
      ? scanDraft
        ? context.queue && onNext && extraPatches.length === 0
          ? m.ai_confirm_next()
          : m.ai_adopt_confirm()
        : m.annotation_save_confirm()
      : command === "save"
        ? m.save_action()
        : m.annotation_next_unreviewed();
  useWorkbenchKeys({
    Enter: enabled && !focused && command !== "save" ? primary : undefined,
  });
  useSaveKey(enabled && command !== "next" ? primary : undefined);

  return (
    <>
      <WorkbenchStatus>
        <Status tone={status.tone}>{status.label()}</Status>
      </WorkbenchStatus>
      <ShellActions>
        {standing === "edited" ? (
          <Button type="text" disabled={busy} onClick={session.discard}>
            {m.annotation_discard_edits()}
          </Button>
        ) : null}
        {dirty && unverified ? (
          <Button type="text" disabled={!ready} onClick={save}>
            {m.annotation_save_draft()}
          </Button>
        ) : null}
        {context.actions}
        {scan ? (
          <Button type="text" disabled={!ready} onClick={rejectWholeScan}>
            {redraw ? m.ai_reject_redraw() : m.ai_reject_scan()}
          </Button>
        ) : null}
        {primary ? (
          <Tooltip
            hotkey={command === "save" ? "mod+s" : "enter"}
            placement="bottom"
          >
            <Button
              type="primary"
              loading={saving}
              disabled={!enabled}
              onClick={primary}
            >
              {label}
            </Button>
          </Tooltip>
        ) : null}
        <div inert={busy || undefined} className="contents">
          <ActionIcon
            icon={History}
            size="header"
            title={m.annotation_history()}
            tooltipProps={{ placement: "bottom" }}
            onClick={() => {
              setComparing(false);
              setHistory(true);
            }}
          />
          {context.menu}
        </div>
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
      {preview || redrawDraft ? (
        <WorkbenchAlert>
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
        </WorkbenchAlert>
      ) : null}
      {session.conflict ? (
        <WorkbenchAlert>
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
        </WorkbenchAlert>
      ) : null}
      {context.alert ? <WorkbenchAlert>{context.alert}</WorkbenchAlert> : null}
      {unclear ? (
        <WorkbenchAlert>
          <UnclearAlert />
        </WorkbenchAlert>
      ) : null}
      <WorkbenchToolbar
        label={m.annotation_tools()}
        inert={busy || history || compare}
      >
        <ToolbarButton
          render={
            <ActionIcon
              icon={locked ? LockOpen : Lock}
              size="small"
              title={locked ? m.annotation_unlock() : m.annotation_lock()}
              tooltipProps={{ placement: "bottom" }}
              onClick={() => {
                session.setSelectedId(null);
                setEditLocked(!locked);
              }}
            />
          }
        />
        {locked ? null : (
          <>
            <ToolbarSeparator />
            <EditTools
              modelId={model.id}
              classes={model.classes}
              tally={tally(instances)}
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
      <WorkbenchInspector>
        <CountsSection
          modelId={model.id}
          classes={model.classes}
          title={context.counted ? m.unit_canvas_count() : undefined}
          counted={context.counted ?? model.classes}
          counts={tally(shownInstances)}
        >
          {detections ? (
            <Flexbox gap={10} className="border-t pt-3">
              <Form.Field
                layout="horizontal"
                label={m.annotation_compare_detection()}
                desc={m.annotation_compare_detection_count({
                  count: detections.length,
                })}
              >
                <Switch
                  size="small"
                  checked={detecting}
                  onChange={setDetecting}
                />
              </Form.Field>
              <Button
                block
                size="small"
                icon={Download}
                type={review.annotation || scan ? "dashed" : "default"}
                disabled={!ready}
                onClick={loadDetections}
              >
                {m.annotation_load_detection()}
              </Button>
            </Flexbox>
          ) : null}
        </CountsSection>
        {scan && review.validation ? (
          <WorkbenchSection>
            <Alert type="warning" title={m.ai_validation_warning()} />
          </WorkbenchSection>
        ) : null}
        <ChecksSection
          review={review}
          checks={checks.length}
          proposed={scanDraft ? instances.length : undefined}
          at={checkAt < 0 ? null : checkAt}
          onStep={stepCheck}
        />
        {scan && extraPatches.length > 0 && (
          <WorkbenchSection>
            <Alert
              type="info"
              title={m.annotation_queued_patches({
                count: extraPatches.length,
              })}
            />
          </WorkbenchSection>
        )}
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
            disabled={dirty || saving || !!session.conflict}
            action={decision}
          />
        ) : null}
        {context.sections}
        <UnclearSection digest={review.ref.digest} unclear={unclear} />
        <DetailsSection review={review} facts={context.facts} />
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
            available={
              scanDraft ? ["boxes", "ids", "checks"] : ["boxes", "ids"]
            }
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
        <ChecksLayer
          image={review}
          checks={checks}
          layers={preview || compare ? NOTHING_DRAWN : drawn}
        />
      </ImageViewport>
    </>
  );
}
