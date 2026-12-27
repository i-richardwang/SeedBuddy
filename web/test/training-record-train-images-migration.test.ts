import { afterEach, expect, test } from "bun:test";

import { SEED_DETECTOR } from "../src/domain/models/builtins";
import {
  applyBefore,
  applyFrom,
  type MigrationDatabase,
  openMigrationDatabase,
} from "./migration-database";

const MIGRATION = "0031_training_record_train_images_integrity";
const MODEL = "seeds";
const VALID_DIGEST = "a".repeat(64);
const SECOND_VALID_DIGEST = "b".repeat(64);

let db: MigrationDatabase;
afterEach(() => db.close());

test("0031 adds the image_id index and digest check constraint to training_record_train_images", async () => {
  db = await openMigrationDatabase();
  await applyBefore(db, MIGRATION);

  await db.rows(
    `insert into models(id,name,classes,numerator_classes,denominator_classes,area,annotation)
     values($1,$1,'["seed"]','["seed"]','["seed"]','image',$2)`,
    [MODEL, SEED_DETECTOR.annotation],
  );
  await db.rows(
    `insert into training_records(id,model_id,created_at,recipe,kind,external_corpus,train_membership_known)
     values('r1',$1,now(),'{}','offline','{}',true)`,
    [MODEL],
  );
  await db.rows(
    `insert into training_record_train_images(record_id,model_id,image_id)
     values('r1',$1,$2)`,
    [MODEL, VALID_DIGEST],
  );

  await applyFrom(db, MIGRATION);

  expect(
    await db.rows<{ image_id: string }>(
      "select image_id from training_record_train_images where record_id = 'r1'",
    ),
  ).toEqual([{ image_id: VALID_DIGEST }]);

  const indexes = await db.rows<{ indexname: string; indexdef: string }>(
    "select indexname, indexdef from pg_indexes where tablename = 'training_record_train_images' and indexname = 'training_record_train_images_image_idx'",
  );
  expect(indexes).toHaveLength(1);
  expect(indexes[0]!.indexdef).toContain("(image_id)");

  await db.rows(
    `insert into training_record_train_images(record_id,model_id,image_id)
     values('r1',$1,$2)`,
    [MODEL, SECOND_VALID_DIGEST],
  );

  for (const invalid of ["not-a-digest", "A".repeat(64), "a".repeat(63)]) {
    await expect(
      db.rows(
        `insert into training_record_train_images(record_id,model_id,image_id)
         values('r1',$1,$2)`,
        [MODEL, invalid],
      ),
    ).rejects.toThrow("training_record_train_images_image_id_check");
  }
});
