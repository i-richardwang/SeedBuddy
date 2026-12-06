import { CopyPlus, Pencil, Trash2 } from "lucide-react";
import { useState } from "react";

import type { Treatment } from "../../domain/experiments/schema";
import { removeTreatment } from "../../functions/experiments";
import { m } from "../../paraglide/messages";
import { RowMenu } from "../../ui/ActionsMenu";
import { useConfirmDestructive } from "../../ui/confirmDestructive";
import type { DropdownItem } from "../../ui/kit/DropdownMenu";
import { toast } from "../../ui/kit/Toast";
import { ReplicatesDialog } from "./ReplicatesDialog";
import { TreatmentDialog } from "./TreatmentDialog";

type Action = "edit" | "replicates";

export function TreatmentMenu({
  experiment,
  treatment,
  deletable,
}: {
  experiment: string;
  treatment: Treatment;
  deletable: boolean;
}) {
  const confirmDestructive = useConfirmDestructive();
  const [open, setOpen] = useState<Action | null>(null);
  const close = () => setOpen(null);

  const items: DropdownItem[] = [
    {
      key: "replicates",
      icon: CopyPlus,
      label: m.treatment_menu_add_replicates(),
      onClick: () => setOpen("replicates"),
    },
    {
      key: "edit",
      icon: Pencil,
      label: m.treatment_menu_edit(),
      onClick: () => setOpen("edit"),
    },
    { type: "divider" },
    {
      key: "delete",
      icon: Trash2,
      danger: true,
      disabled: !deletable,
      label: m.treatment_menu_delete(),
      onClick: () =>
        confirmDestructive({
          title: m.item_delete_title({ name: treatment.name }),
          content: m.treatment_delete_note(),
          confirmLabel: m.treatment_delete(),
          failure: m.treatment_not_deleted(),
          onConfirm: async () => {
            await removeTreatment({
              data: { experiment, treatment: treatment.id },
            });
          },
          onSuccess: () => {
            toast.success(m.item_deleted({ name: treatment.name }));
          },
        }),
    },
  ];

  return (
    <>
      <RowMenu label={m.item_actions({ name: treatment.name })} items={items} />
      <TreatmentDialog
        experiment={experiment}
        treatment={treatment}
        open={open === "edit"}
        onClose={close}
      />
      <ReplicatesDialog
        experiment={experiment}
        treatment={treatment}
        open={open === "replicates"}
        onClose={close}
      />
    </>
  );
}
