import { Ban, Download, Lock, LockOpen } from "lucide-react";
import { type ReactNode, useReducer, useState } from "react";

import {
  type PendingSuggestion,
  type Review,
  scanChecks,
  sourceInstances,
  suggestionRegion,
} from "../../domain/annotation/readings";
import {
  OPEN_CANVAS,
  projectWorkbench,
  reduceWorkbench,
} from "../../domain/annotation/workbench";
import type { DishCircle, DishState } from "../../domain/images/coverage";
import { tally } from "../../domain/models/classes";
import type { Model } from "../../domain/models/schema";
import { m } from "../../paraglide/messages";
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
import { Tag } from "../../ui/kit/Tag";
import { ToolbarButton, ToolbarSeparator } from "../../ui/kit/Toolbar";
import { Tooltip } from "../../ui/kit/Tooltip";
import { formatCount } from "../../ui/numbers";
import {
  useRevealWorkbenchImage,
  Workbench,
  WorkbenchInspector,
  WorkbenchSection,
  WorkbenchSectionSkeleton,
  WorkbenchSkeleton,
  WorkbenchStatus,
  WorkbenchToolbar,
} from "../../ui/shell/Workbench";
import { UnclearSection, UnclearTag } from "../images/unclear";
import { CommitBar } from "./CommitBar";
import { DishControls } from "./DishFraming";
import { rejectScanLabel, useImageDecisions } from "./decisions";
import { ChecksSection, CountsSection, DetailsSection } from "./inspector";
import { useEditKeys, useReviewKeys } from "./keys";
import { standingStatus } from "./labels";
import { useEditLocked } from "./lock";
import { RevisionHistory } from "./RevisionHistory";
import { SuggestionReview } from "./SuggestionReview";
import { useImageSession } from "./session";
import { EditTools } from "./tools";
import type { ImageWorkbenchContext } from "./types";
import { WorkbenchCanvas } from "./WorkbenchCanvas";
import { WorkbenchNotice } from "./WorkbenchNotice";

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
  const [detecting, setDetecting] = useState(compareDetection);
  const [requestedDetection, setRequestedDetection] =
    useState(compareDetection);
  if (requestedDetection !== compareDetection) {
    setRequestedDetection(compareDetection);
    setDetecting(compareDetection);
  }
  const { pendingScan: scan, pendingAi } = review;
  const suggestions = pendingAi.filter((row) => !row.fullScan);
  const pending = pendingAi.length > 0 || scan !== null;
  const detections = sourceInstances(review, "detection");

  const [locked, setEditLocked] = useEditLocked(!pending && review.complete);
  const decision = useAsyncAction();
  const session = useImageSession({ review, model });
  const busy = session.saving !== null || session.saveBusy || decision.busy;
  const [state, dispatch] = useReducer(reduceWorkbench, OPEN_CANVAS);
  const view = projectWorkbench(state, {
    locked,
    busy,
    conflicted: session.conflicted,
    dirty: session.dirty,
    confirmed: review.complete,
    scan,
    scanOnCanvas: session.scanOnCanvas,
    suggestionIds: suggestions.map(({ id }) => id),
  });
  const { mode, visit } = view;
  const leaveVisit = () => dispatch({ type: "leaveVisit" });
  const onSettled = context.queue ? onNext : undefined;
  const decisions = useImageDecisions({
    review,
    session,
    view,
    onSettled,
    onRejected: leaveVisit,
  });

  const instances =
    mode.kind === "preview"
      ? mode.preview.instances
      : mode.kind === "compare"
        ? (review.annotation?.instances ?? [])
        : session.instances;
  const focused = suggestions.find((row) => row.id === view.focusedId);
  const checks = session.scanOnCanvas
    ? scanChecks(review, session.instances)
    : [];
  const checkAt = checks.findIndex((check) => check.id === visit?.id);
  const region = focused ? suggestionRegion(focused) : checks[checkAt]?.bbox;

  const holdBefore = (held: boolean) => dispatch({ type: "before", held });
  const frame = (circle: DishCircle | null) =>
    dispatch(circle ? { type: "frameDish", circle } : { type: "endFraming" });
  const closeHistory = () => dispatch({ type: "closeHistory" });
  const setLocked = (next: boolean) => {
    session.select(null);
    setEditLocked(next);
  };
  const revealImage = useRevealWorkbenchImage();
  const focusSuggestion = (row?: PendingSuggestion) => {
    session.select(null);
    if (!row) {
      leaveVisit();
      return;
    }
    dispatch({ type: "focusSuggestion", id: row.id });
    revealImage();
  };
  const stepCheck = (index: number) => {
    const check = checks[(index + checks.length) % checks.length];
    if (check) dispatch({ type: "visitCheck", id: check.id });
    revealImage();
  };

  useReviewKeys({ before: view.comparable ? holdBefore : undefined });
  const panning = useEditKeys(view.editable, {
    undo: session.undo,
    redo: session.redo,
    box: focused
      ? undefined
      : {
          classes: model.classes,
          reclassify: session.changeClass,
          remove: session.deleteSelected,
          deselect: () => session.select(null),
        },
  });
  const status = standingStatus(session.standing);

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
      <CommitBar
        review={review}
        session={session}
        view={view}
        decisions={decisions}
        busy={busy}
        context={context}
        onNext={onNext}
        onHistory={() =>
          dispatch({
            type: state.kind === "history" ? "closeHistory" : "openHistory",
          })
        }
      />
      {state.kind === "history" ? (
        <RevisionHistory
          reference={review.ref}
          head={review.revisionId}
          dirty={session.dirty}
          previewId={state.preview?.id ?? null}
          onPreview={(preview) => dispatch({ type: "preview", preview })}
          onClose={closeHistory}
          onRestore={() => {
            closeHistory();
            leaveVisit();
          }}
        />
      ) : null}
      <WorkbenchNotice
        view={view}
        fallback={context.alert}
        rejectLabel={scan && rejectScanLabel(scan)}
        onReload={session.reload}
        onReject={decisions.rejectScan}
        onExitPreview={() => dispatch({ type: "preview", preview: null })}
        onBefore={holdBefore}
      />
      {view.toolbar ? (
        <WorkbenchToolbar
          label={m.annotation_tools()}
          inert={busy || mode.kind === "compare"}
        >
          {locked ? (
            <ToolbarButton
              render={
                <Button
                  size="small"
                  type="text"
                  icon={LockOpen}
                  aria-label={m.annotation_unlock()}
                  onClick={() => setLocked(false)}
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
                    onClick={() => setLocked(true)}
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
          used={context.used}
          counts={tally(instances)}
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
                  disabled={!view.ready || locked}
                  onClick={decisions.loadDetection}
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
            scan && view.commit.scanRejectable ? (
              <Button
                size="small"
                type="text"
                danger
                icon={Ban}
                flush="start"
                className="self-start"
                disabled={!view.ready}
                onClick={decisions.rejectScan}
              >
                {rejectScanLabel(scan)}
              </Button>
            ) : undefined
          }
        />
        {scan && suggestions.length > 0 ? (
          <Alert
            type="info"
            title={m.annotation_queued_patches({ count: suggestions.length })}
          />
        ) : null}
        {!scan && pending ? (
          <SuggestionReview
            review={review}
            classes={model.classes}
            focused={focused}
            onFocus={focusSuggestion}
            onSettled={review.complete ? onSettled : undefined}
            before={mode.kind === "suggestion" && mode.before}
            onBefore={holdBefore}
            dirty={session.dirty}
            disabled={!view.ready}
            action={decision}
          />
        ) : null}
        {context.sections}
        {model.area === "dish" && (
          <DishControls
            image={review}
            dish={dish}
            circle={view.circle}
            onCircle={frame}
            disabled={!view.framable}
          />
        )}
        <UnclearSection digest={review.ref.digest} unclear={unclear} />
        <DetailsSection
          review={review}
          facts={context.facts}
          collapsible={context.detailsCollapsible}
        />
      </WorkbenchInspector>
      <WorkbenchCanvas
        model={model}
        review={review}
        dish={dish}
        session={session}
        view={view}
        instances={instances}
        focused={focused}
        checks={checks}
        focus={region && visit ? { key: String(visit.count), region } : null}
        detecting={detecting}
        panning={panning}
        stepping={stepping}
        onSelect={(id) => {
          if (id) leaveVisit();
          session.select(id);
        }}
        onCircle={frame}
      />
    </>
  );
}
