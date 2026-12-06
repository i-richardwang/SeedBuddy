import type { ReactNode } from "react";

import type { Review } from "../../domain/annotation/readings";
import {
  classCount,
  countClasses,
  countsEveryClass,
  type Tally,
} from "../../domain/models/classes";
import { m } from "../../paraglide/messages";
import { IdentifierName } from "../../ui/IdentifierName";
import { Descriptions, DescriptionsItem } from "../../ui/kit/Descriptions";
import { Form } from "../../ui/kit/Form";
import { ProgressMeter } from "../../ui/kit/Progress";
import { StatisticHero } from "../../ui/kit/Statistic";
import { Text } from "../../ui/kit/Text";
import { countedClassesLabel } from "../../ui/model-names";
import { formatCount } from "../../ui/numbers";
import { Stepper } from "../../ui/Stepper";
import { WorkbenchSection } from "../../ui/shell/Workbench";
import { ClassLabel } from "./ClassLabel";

export function CountsSection({
  modelId,
  classes,
  counted,
  counts,
  title,
  children,
}: {
  modelId: string;
  classes: string[];
  counted: readonly string[];
  counts: Tally;
  title?: string;
  children?: ReactNode;
}) {
  return (
    <WorkbenchSection>
      <StatisticHero
        size="compact"
        title={title ?? m.counts_label()}
        value={formatCount(countClasses(counts, counted))}
        facts={
          countsEveryClass(counted, classes)
            ? undefined
            : [
                m.annotation_counted_classes({
                  classes: countedClassesLabel(counted, modelId),
                }),
              ]
        }
      />
      {classes.length > 1 ? (
        <Descriptions justified>
          {classes.map((name) => (
            <DescriptionsItem
              key={name}
              label={
                <ClassLabel modelId={modelId} classes={classes} name={name} />
              }
            >
              {counted.includes(name) ? (
                formatCount(classCount(counts, name))
              ) : (
                <Text as="span" type="quaternary" className="line-through">
                  {formatCount(classCount(counts, name))}
                </Text>
              )}
            </DescriptionsItem>
          ))}
        </Descriptions>
      ) : null}
      {children}
    </WorkbenchSection>
  );
}

export function ChecksSection({
  review,
  checks,
  reason,
  at,
  onStep,
}: {
  review: Review;
  checks: number;
  reason?: string;
  proposed?: number;
  at: number | null;
  onStep: (index: number) => void;
}) {
  const { progress } = review;
  if (!progress && checks === 0) return null;
  return (
    <WorkbenchSection title={m.ai_suggestions_label()}>
      {progress ? (
        <ProgressMeter
          label={m.annotation_ai_running()}
          count={m.progress_count({
            completed: progress.completed,
            total: progress.total,
          })}
          value={progress.completed}
          max={progress.total}
        />
      ) : null}
      {reason && <Text size="base">{reason}</Text>}
      {checks > 0 ? (
        <div className="flex items-center justify-between gap-3">
          <Text as="span" size="xs" type="secondary">
            {m.annotation_ai_checks()}
          </Text>
          <Stepper
            previous={{
              label: m.annotation_check_previous(),
              onClick: () => onStep(at === null ? checks - 1 : at - 1),
            }}
            next={{
              label: m.annotation_check_next(),
              onClick: () => onStep(at === null ? 0 : at + 1),
            }}
          >
            <Text as="span" type="warning" weight="medium">
              {at === null
                ? formatCount(checks)
                : m.ui_step_position({ index: at + 1, total: checks })}
            </Text>
          </Stepper>
        </div>
      ) : null}
    </WorkbenchSection>
  );
}

export function DetailsSection({
  review,
  facts,
  collapsible = false,
}: {
  review: Review;
  facts?: ReactNode;
  collapsible?: boolean;
}) {
  const { detection } = review;
  if (!facts && !detection) return null;
  const content = (
    <Descriptions>
      {facts}
      {detection ? (
        <DescriptionsItem label={m.version_label()}>
          <IdentifierName id={detection.producer.modelVersionId} />
        </DescriptionsItem>
      ) : null}
    </Descriptions>
  );
  if (collapsible) {
    return (
      <WorkbenchSection>
        <Form.Group collapsible defaultOpen={false} title={m.details_label()}>
          {content}
        </Form.Group>
      </WorkbenchSection>
    );
  }
  return (
    <WorkbenchSection title={m.details_label()}>{content}</WorkbenchSection>
  );
}
