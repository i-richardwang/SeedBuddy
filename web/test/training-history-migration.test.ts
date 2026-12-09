import { expect, test } from "bun:test";
import { PGlite } from "@electric-sql/pglite";

import historicalClaim from "../../tests/fixtures/contracts/training-claim.json";

test("a populated managed job keeps its recipe, attempt and epoch history when training records are introduced", async () => {
  const db = new PGlite();
  try {
    for (const file of [...new Bun.Glob("drizzle/*.sql").scanSync()].sort()) {
      if (file.startsWith("drizzle/0019")) break;
      await db.exec(await Bun.file(file).text());
    }
    await db.exec(`
      insert into models(id,name,task,classes,counted_classes,area,annotation) values('detector','Detector','object_detection','["seed"]','["seed"]','image','{}');
      insert into datasets(id,name,model_id,created_at) values('9163ced2-9a55-46de-9cd6-a6aaeebdfa00','Reviewed','detector',now());
      insert into dataset_snapshots(id,dataset_id,model_id,classes,area,created_at) select 'frozen',id,model_id,'["seed"]','image',now() from datasets;
    `);
    await db.query(
      "insert into training_runs(id,model_id,dataset_snapshot_id,created_at,recipe,status,attempt) values ('train-old','detector','frozen',now(),$1,'paused',2)",
      [JSON.stringify(historicalClaim.run.recipe)],
    );
    await db.exec(`insert into training_epochs(run_id,attempt,epoch,recorded_at,train_box_loss,train_classification_loss,train_regression_loss,val_box_loss,val_classification_loss,val_regression_loss,precision,recall,map50,map50_95,fitness,learning_rate)
      values ('train-old',2,1,now(),1,1,1,1,1,1,0.5,0.5,0.6,0.4,0.42,0.001)`);
    const digest = "a".repeat(64);
    const source = {
      kind: "training_run",
      trainingRunId: "train-old",
      trainingAttempt: 2,
      datasetSnapshotId: "frozen",
    };
    const artifact = {
      kind: "ultralytics",
      digest,
      weights: { digest, bytes: 128 },
      training: historicalClaim.run.recipe,
    };
    await db.query(
      "insert into model_versions(id,model_id,classes,created_at,source,artifact,weights_key) values ('published','detector','[\"seed\"]',now(),$1,$2,'weights')",
      [JSON.stringify(source), JSON.stringify(artifact)],
    );
    await db.query(
      "insert into model_uploads(id,model_id,version_id,weights_key,bundle,expires_at) values ('delivery','detector','published','weights',$1,now())",
      [
        JSON.stringify({
          provenance: { selectedEpoch: 1 },
          training: historicalClaim.run.recipe,
        }),
      ],
    );
    await db.exec(
      "update training_runs set status='succeeded',model_version_id='published' where id='train-old'; update models set current_version_id='published' where id='detector'",
    );
    const imported = {
      kind: "import",
      bundleDigest: digest,
      provenance: { selectedEpoch: 2 },
    };
    await db.query(
      "insert into model_versions(id,model_id,classes,created_at,source,artifact,weights_key) values ('offline','detector','[\"seed\"]',now(),$1,$2,'weights')",
      [JSON.stringify(imported), JSON.stringify(artifact)],
    );
    await db.exec(await Bun.file("drizzle/0019_training_records.sql").text());
    expect(
      (
        await db.query(
          "select r.id, r.recipe, j.attempt, j.status, e.fitness from training_records r join training_jobs j using(id) join training_epochs e on e.run_id=r.id and e.attempt=j.attempt",
        )
      ).rows,
    ).toEqual([
      {
        id: "train-old",
        recipe: historicalClaim.run.recipe,
        attempt: 2,
        status: "succeeded",
        fitness: 0.42,
      },
    ]);
    expect(
      (
        await db.query(
          "select v.id,v.source,v.training_record_id,v.selected_epoch,v.weights_key,m.current_version_id from model_versions v join models m on m.id=v.model_id order by v.id",
        )
      ).rows,
    ).toEqual([
      {
        id: "offline",
        source: imported,
        training_record_id: null,
        selected_epoch: 2,
        weights_key: "weights",
        current_version_id: "published",
      },
      {
        id: "published",
        source,
        training_record_id: "train-old",
        selected_epoch: 1,
        weights_key: "weights",
        current_version_id: "published",
      },
    ]);
    await expect(
      db.exec(
        "insert into training_epochs(run_id, attempt, epoch, recorded_at) values('train-old',2,2,now())",
      ),
    ).rejects.toThrow(/training_epochs_measured_check/);
  } finally {
    await db.close();
  }
});
