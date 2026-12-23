import { identifierLabel } from "../../domain/identifiers/schema";
import { m } from "../../paraglide/messages";

export function joinFacts(facts: readonly string[]): string {
  return facts.reduce(
    (first, second) =>
      first === "" ? second : m.experiment_facts_joined({ first, second }),
    "",
  );
}

export function bindingLabel(pin: string | null, effective: string | null) {
  return effective
    ? pin
      ? m.exp_pinned_version({ version: identifierLabel(effective) })
      : m.exp_follow_version({ version: identifierLabel(effective) })
    : m.exp_no_version();
}
