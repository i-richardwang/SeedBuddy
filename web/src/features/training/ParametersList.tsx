import type { ReactNode } from "react";

import type { TrainingParameters } from "../../domain/training/parameters";
import { m } from "../../paraglide/messages";
import { Descriptions, DescriptionsItem } from "../../ui/kit/Descriptions";
import { Disclosure } from "../../ui/kit/Disclosure";
import { Flexbox } from "../../ui/kit/Flex";
import { SectionHeader } from "../../ui/kit/SectionHeader";
import { Skeleton } from "../../ui/kit/Skeleton";
import { formatNumber } from "../../ui/numbers";
import { parameterLabel, unsetParameterLabel } from "./labels";
import { PARAMETER_GROUPS } from "./parameter-fields";

const [PRIMARY_GROUP, ...SECONDARY_GROUPS] = PARAMETER_GROUPS;
const SECONDARY_COUNT = SECONDARY_GROUPS.reduce(
  (sum, group) => sum + group.parameters.length,
  0,
);

export function ParametersList({
  parameters,
  meta,
}: {
  parameters: TrainingParameters;
  meta?: { label: string; value: ReactNode }[];
}) {
  const value = (key: keyof TrainingParameters) =>
    formatParameter(key, parameters[key]);
  return (
    <Flexbox gap={20}>
      {meta && meta.length > 0 ? (
        <section className="flex flex-col gap-2">
          <SectionHeader
            level={3}
            size="compact"
            title={m.training_config_heading()}
          />
          <Descriptions columns={2}>
            {meta.map((item) => (
              <DescriptionsItem key={item.label} label={item.label}>
                {item.value}
              </DescriptionsItem>
            ))}
          </Descriptions>
        </section>
      ) : null}
      <section className="flex flex-col gap-2">
        <SectionHeader level={3} size="compact" title={PRIMARY_GROUP.title()} />
        <Descriptions justified columns={3}>
          {PRIMARY_GROUP.parameters.map((key) => (
            <DescriptionsItem key={key} label={parameterLabel(key)}>
              {value(key)}
            </DescriptionsItem>
          ))}
        </Descriptions>
      </section>
      <Disclosure title={m.training_all_parameters({ count: SECONDARY_COUNT })}>
        <Flexbox gap={16}>
          {SECONDARY_GROUPS.map((group) => (
            <section key={group.key} className="flex flex-col gap-2">
              <SectionHeader level={4} size="compact" title={group.title()} />
              <Descriptions justified columns={3}>
                {group.parameters.map((key) => (
                  <DescriptionsItem key={key} label={parameterLabel(key)}>
                    {value(key)}
                  </DescriptionsItem>
                ))}
              </Descriptions>
            </section>
          ))}
        </Flexbox>
      </Disclosure>
    </Flexbox>
  );
}

export function ParametersListSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-5">
      <section className="flex flex-col gap-2">
        <SectionHeader
          level={3}
          size="compact"
          title={m.training_config_heading()}
        />
        <Descriptions columns={2}>
          {[0, 1, 2, 3].map((index) => (
            <DescriptionsItem
              key={index}
              label={<Skeleton.Inline width="4em" />}
            >
              <Skeleton.Inline width="8em" />
            </DescriptionsItem>
          ))}
        </Descriptions>
      </section>
      <section className="flex flex-col gap-2">
        <SectionHeader level={3} size="compact" title={PRIMARY_GROUP.title()} />
        <Descriptions justified columns={3}>
          {PRIMARY_GROUP.parameters.map((key) => (
            <DescriptionsItem key={key} label={parameterLabel(key)}>
              <Skeleton.Inline width="4em" />
            </DescriptionsItem>
          ))}
        </Descriptions>
      </section>
    </div>
  );
}

function formatParameter(
  key: keyof TrainingParameters,
  value: number | string | boolean | undefined,
): string {
  if (value === undefined) return unsetParameterLabel(key);
  if (typeof value === "boolean")
    return value ? m.parameter_on() : m.parameter_off();
  return typeof value === "number" ? formatNumber(value) : value;
}
