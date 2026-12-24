import { describe, expect, test } from "bun:test";
import sharp from "sharp";

import {
  CorpusImportInvalidError,
  TagConflictError,
} from "../../domain/corpus/errors";
import { ImageSourceInvalidError } from "../../domain/images/errors";
import { SEED_DETECTOR } from "../../domain/models/builtins";
import { DEFAULT_MODEL_ANNOTATION } from "../../domain/models/schema";
import { listAnnotationRevisions } from "../annotations/public";
import { imageBlobKey } from "../images/keys";
import { storeCanonicalImage } from "../images/store";
import { clearImageUnclear, markImageUnclear } from "../images/unclear";
import { requireBlob } from "../infra/blobs/store";
import { database } from "../infra/db/client";
import { modelSampleTags } from "../infra/db/schema";
import { contentDigest } from "../infra/digest";
import { setModelSettings } from "../models/registry";
import { addInboxPhoto, listInboxPhotos } from "../photos/public";
import { signInAs } from "../testing/auth";
import { observeSamples, reviewedCorpus } from "../testing/corpus";
import {
  analyzedWithDish,
  FIXTURE_COVERAGE,
  imageBytes,
  imageDigest,
  storeTexts,
} from "../testing/images";
import { singleClassVersion } from "../testing/models";
import { readAnnotation } from "../testing/records";
import { handleCanonicalImageUpload } from "../transport/http/image-upload";
import { listManifestRecords } from "./records";
import { importCorpus, readCorpusManifest } from "./transfer";

async function canonicalBytes(content: string) {
  return requireBlob(imageBlobKey((await storeTexts([content]))[0]!));
}

describe("canonical images entering by digest", () => {
  test("are stored untouched under the digest they hash to", async () => {
    const bytes = await canonicalBytes("transfer-bytes");
    const digest = contentDigest(bytes);
    const stored = await storeCanonicalImage(digest, bytes);
    expect(stored.digest).toBe(digest);
    expect(await requireBlob(imageBlobKey(digest))).toEqual(bytes);
    expect(await storeCanonicalImage(digest, bytes)).toEqual(stored);
  });

  test("are refused when the bytes disagree with the digest or the encoding", async () => {
    const bytes = await canonicalBytes("transfer-mismatch");
    await expect(storeCanonicalImage("0".repeat(64), bytes)).rejects.toThrow(
      ImageSourceInvalidError,
    );
    const png = await imageBytes("transfer-png");
    await expect(storeCanonicalImage(contentDigest(png), png)).rejects.toThrow(
      /not a canonical image/,
    );
    const other = await sharp(png).webp().toBuffer();
    await expect(
      storeCanonicalImage(contentDigest(other), new Uint8Array(other)),
    ).rejects.toThrow(/not a canonical image/);
    const transparent = await sharp(Buffer.from([255, 0, 0, 0]), {
      raw: { width: 1, height: 1, channels: 4 },
    })
      .avif()
      .toBuffer();
    await expect(
      storeCanonicalImage(
        contentDigest(transparent),
        new Uint8Array(transparent),
      ),
    ).rejects.toThrow(/not a canonical image/);
  });

  test("answer the transfer route with the digest or the refusal", async () => {
    const bytes = await canonicalBytes("transfer-route");
    const digest = contentDigest(bytes);
    const put = (target: string, body: Uint8Array) =>
      handleCanonicalImageUpload(
        target,
        new Request(`http://workbench/api/images/${target}`, {
          method: "PUT",
          body: Buffer.from(body),
          headers: { "content-length": String(body.byteLength) },
        }),
      );
    const accepted = await put(digest, bytes);
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({ digest });
    expect((await put("f".repeat(64), bytes)).status).toBe(400);
    expect((await put("nonsense", bytes)).status).toBe(400);
  });
});

describe("corpus transfer", () => {
  test("a full corpus can be imported despite a tag named after its model", async () => {
    const { modelId } = await singleClassVersion("legacy-corpus-tag", "v1");
    const manifest = (await readCorpusManifest(modelId))!;
    await (await database()).insert(modelSampleTags).values({
      modelId,
      id: crypto.randomUUID(),
      name: modelId.toUpperCase(),
      createdAt: new Date(),
    });
    expect(await importCorpus(manifest, true)).toEqual({
      modelId,
      tagId: null,
    });
  });
  test("a manifest imports as a new tag with its reviews", async () => {
    const seeded = await reviewedCorpus("transfer-source", ["ts-a", "ts-b"]);
    const manifest = await readCorpusManifest(
      seeded.version.modelId,
      "transfer-source",
    );
    if (!manifest) throw new Error("no manifest");
    expect(manifest.images).toHaveLength(2);
    expect(manifest.images.every((image) => image.annotation)).toBe(true);
    expect(manifest.model.area).toBe("dish");
    expect(manifest.images.map((image) => image.coverage)).toEqual([
      null,
      null,
    ]);

    const other = await observeSamples("transfer-fresh", ["ts-c"]);
    const [otherRecord] = await listManifestRecords(
      other.version.modelId,
      await database(),
      [other.tag.id],
      manifest.model.area,
    );
    if (!otherRecord) throw new Error("no fresh image");
    const fresh = {
      ...manifest,
      tag: "transfer-copy",
      images: manifest.images
        .map((image, index) => ({
          ...image,
          digest: other.digests[0]!,
          width: otherRecord.width,
          height: otherRecord.height,
          bytes: otherRecord.bytes,
          annotation: image.annotation && {
            ...image.annotation,
            image: {
              digest: other.digests[0]!,
              width: otherRecord.width,
              height: otherRecord.height,
            },
          },
          detection: null,
          split: index === 0 ? ("val" as const) : ("train" as const),
        }))
        .slice(0, 1),
    };
    const { user } = await signInAs("member");
    const observer = (await signInAs("member")).user;
    const photo = {
      digest: otherRecord.digest,
      filename: otherRecord.filename,
    };
    for (const owner of [user.id, observer.id])
      await addInboxPhoto(owner, photo);
    const created = await importCorpus(fresh, false, user.id);
    expect(await listInboxPhotos(user.id)).toEqual([]);
    expect(await listInboxPhotos(observer.id)).toMatchObject([photo]);
    expect(
      await listAnnotationRevisions(
        { modelId: created.modelId, digest: otherRecord.digest },
        await database(),
      ),
    ).toMatchObject([{ source: "import", actorName: user.name }]);
    expect(created).toEqual({
      tagId: expect.any(String),
      modelId: seeded.version.modelId,
    });
    expect(await importCorpus(fresh)).toEqual(created);
    const [record] = await listManifestRecords(
      created.modelId,
      await database(),
      [created.tagId!],
      manifest.model.area,
    );
    expect(record?.split).toBe(otherRecord.split);
    expect(record?.filename).toBe(otherRecord.filename);
    expect(record?.annotation).toEqual(fresh.images[0]!.annotation!);
    expect(
      await readAnnotation({
        digest: other.digests[0]!,
        modelId: created.modelId,
      }),
    ).toEqual(fresh.images[0]!.annotation!);

    const again = await readCorpusManifest(
      seeded.version.modelId,
      "transfer-copy",
    );
    expect(again?.images[0]?.annotation).toEqual(fresh.images[0]!.annotation!);
  });

  test("a manifest says which photographs are unclear, and an import never clears a mark made here", async () => {
    const source = await observeSamples("transfer-unclear-source", [
      "tu-fogged",
      "tu-clear",
      "tu-local",
    ]);
    const [fogged, clear, local] = source.digests;
    await markImageUnclear({ digest: fogged! });
    const manifest = await readCorpusManifest(
      source.version.modelId,
      "transfer-unclear-source",
    );
    if (!manifest) throw new Error("no manifest");
    const said = new Map(
      manifest.images.map((image) => [image.digest, image.unclear]),
    );
    expect([fogged, clear, local].map((digest) => said.get(digest!))).toEqual([
      true,
      false,
      false,
    ]);

    await clearImageUnclear({ digest: fogged! });
    await markImageUnclear({ digest: local! });
    await importCorpus({ ...manifest, tag: "transfer-unclear-copy" });
    const copy = await readCorpusManifest(
      source.version.modelId,
      "transfer-unclear-copy",
    );
    expect(
      new Set(copy?.images.filter((i) => i.unclear).map((i) => i.digest)),
    ).toEqual(new Set([fogged!, local!]));
  });

  test("a manifest the workbench cannot hold changes nothing", async () => {
    const seeded = await reviewedCorpus("transfer-held", ["th-a"]);
    const manifest = await readCorpusManifest(
      seeded.version.modelId,
      "transfer-held",
    );
    if (!manifest) throw new Error("no manifest");
    const attempt = (change: Partial<typeof manifest>) =>
      importCorpus({ ...manifest, ...change });

    expect(await attempt({})).toMatchObject({ modelId: manifest.model.id });
    await expect(
      attempt({
        tag: "transfer-held-2",
        model: { ...manifest.model, id: "transfer-nowhere" },
      }),
    ).rejects.toThrow(/Unknown model/);
    await expect(
      attempt({
        tag: "transfer-held-2",
        model: { ...manifest.model, classes: ["seed", "mould"] },
        images: [],
      }),
    ).rejects.toThrow(/has classes/);
    await expect(
      attempt({
        tag: "transfer-held-2",
        model: { ...manifest.model, classes: ["germinated", "ungerminated"] },
        images: [],
      }),
    ).rejects.toThrow(/has classes/);
    const unreviewed = manifest.images.map((image) => ({
      ...image,
      annotation: null,
      detection: null,
    }));
    await expect(
      attempt({
        tag: "transfer-held-2",
        images: unreviewed.map((image) => ({
          ...image,
          digest: "e".repeat(64),
        })),
      }),
    ).rejects.toThrow(/not stored/);
    await expect(
      attempt({
        tag: "transfer-held-2",
        images: unreviewed.map((image) => ({
          ...image,
          width: image.width + 1,
        })),
      }),
    ).rejects.toThrow(/other metadata/);
    await expect(
      attempt({
        tag: "transfer-held-2",
        images: unreviewed.map((image) => ({
          ...image,
          bytes: image.bytes + 1,
        })),
      }),
    ).rejects.toThrow(/other metadata/);
    await expect(
      attempt({
        tag: "transfer-held-2",
        images: manifest.images.map((i) => ({
          ...i,
          annotation: i.annotation && {
            ...i.annotation,
            instances: [
              {
                id: "different",
                class: "germinated",
                bbox: { x: 0, y: 0, width: 1, height: 1 },
              },
            ],
          },
        })),
      }),
    ).rejects.toBeInstanceOf(CorpusImportInvalidError);
    expect(
      await readCorpusManifest(seeded.version.modelId, "transfer-held-2"),
    ).toBeNull();

    expect(
      await importCorpus({
        ...manifest,
        tag: "transfer-held-2",
        images: unreviewed,
      }),
    ).toEqual({
      tagId: expect.any(String),
      modelId: manifest.model.id,
    });
    expect(await imageDigest("th-a")).toBe(unreviewed[0]!.digest);

    expect(
      await importCorpus({
        ...manifest,
        tag: "transfer-held-earlier",
        model: { ...manifest.model, classes: ["ungerminated", "germinated"] },
        images: unreviewed,
      }),
    ).toMatchObject({
      tagId: expect.any(String),
      modelId: manifest.model.id,
    });
  });

  test("concurrent imports create the tag exactly once", async () => {
    const seeded = await reviewedCorpus("transfer-race-source", ["race"]);
    const source = await readCorpusManifest(
      seeded.version.modelId,
      "transfer-race-source",
    );
    if (!source) throw new Error("no manifest");
    const manifest = {
      ...source,
      tag: "transfer-race",
      images: source.images.map((image) => ({
        ...image,
        detection: null,
        annotation: null,
      })),
    };

    const results = await Promise.allSettled([
      importCorpus(manifest, true),
      importCorpus(manifest, true),
    ]);

    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    const rejected = results.find((result) => result.status === "rejected");
    expect(rejected?.reason).toBeInstanceOf(TagConflictError);
    expect(
      (await readCorpusManifest(seeded.version.modelId, "transfer-race"))?.model
        .id,
    ).toBe(source.model.id);
  });
});

describe("dish corpora", () => {
  test("a manifest frames each image to the dish its analysis found, as the model's area asks", async () => {
    const version = await singleClassVersion(
      "transfer-dish-detector",
      "dish-v1",
    );
    const settings = {
      model: version.modelId,
      numeratorClasses: SEED_DETECTOR.classes,
      denominatorClasses: SEED_DETECTOR.classes,
      annotation: DEFAULT_MODEL_ANNOTATION,
    };
    await setModelSettings({ ...settings, area: "dish" });
    await observeSamples(
      "transfer-dish",
      ["dish-framed", "dish-unframed"],
      version,
    );
    const framed = await imageDigest("dish-framed");
    await analyzedWithDish(framed);
    const manifest = (await readCorpusManifest(
      version.modelId,
      "transfer-dish",
    ))!;
    expect(manifest.model.area).toBe("dish");
    expect(
      Object.fromEntries(manifest.images.map((i) => [i.digest, i.coverage])),
    ).toEqual({
      [framed]: FIXTURE_COVERAGE,
      [await imageDigest("dish-unframed")]: null,
    });
    await setModelSettings({ ...settings, area: "image" });
    const whole = (await readCorpusManifest(version.modelId, "transfer-dish"))!;
    expect(whole.model.area).toBe("image");
    expect(whole.images.map((i) => i.coverage)).toEqual([null, null]);
  });
});
