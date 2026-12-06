import type { DishState } from "../../domain/images/coverage";
import { m } from "../../paraglide/messages";
import { Tag } from "../../ui/kit/Tag";

const DISH_STATUS_LABELS: Record<DishState["status"], () => string> = {
  detected: m.dish_detected,
  absent: m.dish_absent,
  pending: m.dish_pending,
  manual: m.dish_manual,
  disabled: m.dish_disabled,
};

export function dishStatusLabel(status: DishState["status"]): string {
  return DISH_STATUS_LABELS[status]();
}

export function DishStatusTag({ status }: { status: DishState["status"] }) {
  return (
    <Tag size="small" color={status === "absent" ? "warning" : undefined}>
      {dishStatusLabel(status)}
    </Tag>
  );
}
