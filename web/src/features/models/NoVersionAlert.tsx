import { Link } from "@tanstack/react-router";

import { m } from "../../paraglide/messages";
import { Alert } from "../../ui/kit/Alert";
import { Button } from "../../ui/kit/Button";
export function NoVersionAlert({ model }: { model: string }) {
  return (
    <Alert
      type="info"
      title={m.model_counting_inactive()}
      action={
        <Button
          size="small"
          render={<Link to="/models/$model" params={{ model }} />}
        >
          {m.model_open()}
        </Button>
      }
    />
  );
}
