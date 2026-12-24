import { describe, expect, test } from "bun:test";

import { observedTwice } from "../testing/experiments";
import { photoSlotsDetail } from "./photo-slots-detail";

describe("a day's photograph slots", () => {
  test("hold every unit with the day it left, and the day's photographs", async () => {
    const { experiment, units, first } = await observedTwice("Slots");
    const slots = await photoSlotsDetail({
      experiment: experiment.id,
      observation: first.id,
    });
    expect(slots!.map(({ code, leftOn }) => [code, leftOn])).toEqual([
      ["A-1", null],
      ["A-2", null],
      ["A-3", null],
      ["B-1", null],
      ["B-2", "2026-08-08"],
    ]);
    expect(
      slots!.filter((slot) => slot.photo !== null).map((slot) => slot.id),
    ).toEqual(["A-1", "A-2", "B-1"].map((code) => units.get(code)!));
    expect(new Set(slots!.map((slot) => slot.treatment)).size).toBe(2);
    // Nothing was photographed before the first observation.
    expect(slots!.every((slot) => slot.previous === null)).toBe(true);
  });

  test("show each unit's last photograph before the day", async () => {
    const { experiment, first, second } = await observedTwice("Slots before");
    const [then, later, fresh] = await Promise.all([
      photoSlotsDetail({ experiment: experiment.id, observation: first.id }),
      photoSlotsDetail({ experiment: experiment.id, observation: second.id }),
      photoSlotsDetail({ experiment: experiment.id }),
    ]);
    for (const [index, slot] of later!.entries()) {
      const earlier = then![index]!.photo;
      expect(slot.previous).toEqual(
        earlier ? { digest: earlier, observedOn: first.observedOn } : null,
      );
    }
    // An observation still to be recorded follows every photograph taken.
    for (const [index, slot] of fresh!.entries()) {
      const { photo, previous } = later![index]!;
      expect(slot.photo).toBeNull();
      expect(slot.previous).toEqual(
        photo ? { digest: photo, observedOn: second.observedOn } : previous,
      );
    }
  });

  test("are nothing for an observation the experiment does not have", async () => {
    const { experiment } = await observedTwice("Slots unknown");
    expect(
      await photoSlotsDetail({
        experiment: experiment.id,
        observation: crypto.randomUUID(),
      }),
    ).toBeNull();
  });
});
