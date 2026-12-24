-- `counted_classes` on an observation said both what that day counted and, on the first day, what
-- every later rate divided by. An experiment now states each of the two once, for all of its days.
ALTER TABLE "models" ADD COLUMN "numerator_classes" jsonb;
--> statement-breakpoint
ALTER TABLE "models" ADD COLUMN "denominator_classes" jsonb;
--> statement-breakpoint
-- The seed detector came counting every viable seed, so that a first day gave a denominator. What its
-- experiments ask for is how many germinated. A default somebody chose for themselves stays.
UPDATE models SET
  denominator_classes = counted_classes,
  numerator_classes = CASE
    WHEN id = 'seed-detector' AND classes @> '["germinated"]'
      AND counted_classes = '["ungerminated","germinated","dead"]' THEN '["germinated"]'::jsonb
    ELSE counted_classes
  END;
--> statement-breakpoint
ALTER TABLE "models" ALTER COLUMN "numerator_classes" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "models" ALTER COLUMN "denominator_classes" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "models" ADD CONSTRAINT "models_numerator_classes_check" CHECK (jsonb_typeof("models"."numerator_classes") = 'array' and jsonb_array_length("models"."numerator_classes") > 0);
--> statement-breakpoint
ALTER TABLE "models" ADD CONSTRAINT "models_denominator_classes_check" CHECK (jsonb_typeof("models"."denominator_classes") = 'array' and jsonb_array_length("models"."denominator_classes") > 0);
--> statement-breakpoint
ALTER TABLE "models" DROP CONSTRAINT "models_counted_classes_check";
--> statement-breakpoint
ALTER TABLE "models" DROP COLUMN "counted_classes";
--> statement-breakpoint
ALTER TABLE "experiments" ADD COLUMN "numerator_classes" jsonb;
--> statement-breakpoint
ALTER TABLE "experiments" ADD COLUMN "baseline_mode" text;
--> statement-breakpoint
ALTER TABLE "experiments" ADD COLUMN "denominator_classes" jsonb;
--> statement-breakpoint
ALTER TABLE "experiments" ADD COLUMN "default_initial_count" integer;
--> statement-breakpoint
-- Every existing rate divides by the first day's classes, on whichever day a unit takes its
-- baseline, so that day gives the denominator. The last day shows what the experiment came to
-- measure. A single day served as both. Where the seed detector's day still has the classes the model
-- came with, it was the denominator, as for the model above. Any other choice of classes was somebody's
-- own, and stays.
UPDATE experiments e SET
  baseline_mode = 'measured_day',
  denominator_classes = coalesce(days.first_classes, m.denominator_classes),
  numerator_classes = CASE
    WHEN days.total = 0 THEN m.numerator_classes
    WHEN days.total = 1 AND m.id = 'seed-detector' AND m.classes @> '["germinated"]'
      AND days.first_classes = '["ungerminated","germinated","dead"]' THEN '["germinated"]'::jsonb
    ELSE days.last_classes
  END
FROM models m, (
  SELECT x.id, count(o.id) AS total,
    (array_agg(o.counted_classes ORDER BY o.observed_on))[1] AS first_classes,
    (array_agg(o.counted_classes ORDER BY o.observed_on DESC))[1] AS last_classes
  FROM experiments x
  LEFT JOIN experiment_observations o ON o.experiment_id = x.id
  GROUP BY x.id
) days
WHERE m.id = e.model_id AND days.id = e.id;
--> statement-breakpoint
ALTER TABLE "experiments" ALTER COLUMN "numerator_classes" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "experiments" ALTER COLUMN "baseline_mode" SET NOT NULL;
--> statement-breakpoint
ALTER TABLE "experiments" ADD CONSTRAINT "experiments_numerator_classes_check" CHECK (jsonb_typeof("experiments"."numerator_classes") = 'array' and jsonb_array_length("experiments"."numerator_classes") > 0);
--> statement-breakpoint
ALTER TABLE "experiments" ADD CONSTRAINT "experiments_measurement_check" CHECK (case "experiments"."baseline_mode"
        when 'measured_day' then "experiments"."denominator_classes" is not null and jsonb_typeof("experiments"."denominator_classes") = 'array' and jsonb_array_length("experiments"."denominator_classes") > 0 and "experiments"."default_initial_count" is null
        when 'fixed_count' then "experiments"."denominator_classes" is null and "experiments"."default_initial_count" is not null and "experiments"."default_initial_count" between 1 and 100000
        when 'same_day' then "experiments"."denominator_classes" is not null and jsonb_typeof("experiments"."denominator_classes") = 'array' and jsonb_array_length("experiments"."denominator_classes") > 0 and "experiments"."denominator_classes" @> "experiments"."numerator_classes" and "experiments"."default_initial_count" is null
        else false
      end);
--> statement-breakpoint
-- One measurement cannot say what days that counted different classes said. Each day keeps its own
-- list until the application has kept the results it gave as a release, before it first starts
-- (`upgradeLegacyResults`). Nothing writes the column after that.
ALTER TABLE "experiment_observations" DROP CONSTRAINT "experiment_observations_counted_classes_check";
--> statement-breakpoint
ALTER TABLE "experiment_observations" RENAME COLUMN "counted_classes" TO "legacy_counted_classes";
--> statement-breakpoint
ALTER TABLE "experiment_observations" ALTER COLUMN "legacy_counted_classes" DROP NOT NULL;
--> statement-breakpoint
ALTER TABLE "experiment_observations" ADD CONSTRAINT "experiment_observations_legacy_classes_check" CHECK ("experiment_observations"."legacy_counted_classes" is null or (jsonb_typeof("experiment_observations"."legacy_counted_classes") = 'array' and jsonb_array_length("experiment_observations"."legacy_counted_classes") > 0));
--> statement-breakpoint
-- What one unit started with, where it differs from the experiment's default.
ALTER TABLE "experiment_units" ADD COLUMN "initial_count" integer;
--> statement-breakpoint
ALTER TABLE "experiment_units" ADD CONSTRAINT "experiment_units_initial_count_check" CHECK ("experiment_units"."initial_count" is null or "experiment_units"."initial_count" between 1 and 100000);