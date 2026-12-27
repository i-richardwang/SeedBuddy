import { expect, spyOn, test } from "bun:test";
import { sql } from "drizzle-orm";

import { MAX_CORPUS_IMAGES } from "../../../domain/corpus/limits";
import { ClassInvalidError } from "../../../domain/models/errors";
import { Route as ArchiveRoute } from "../../../routes/models.$model.archive";
import * as corpusPublic from "../../corpus/public";
import { database } from "../../infra/db/client";
import { createModel } from "../../models/public";
import { serveCorpusImport, serveCorpusManifest } from "./corpus-transfer";

function request(model: string, classes: string[], tag: string | null = null) {
  const body = JSON.stringify({
    schemaVersion: 1,
    tag,
    model: { id: model, classes, area: "image" },
    images: [],
  });
  return new Request("http://localhost/transfer", {
    method: "PUT",
    headers: {
      "content-length": String(new TextEncoder().encode(body).byteLength),
    },
    body,
  });
}

test("transfer returns structured refusals and 409 for invalid imports, with 404 for an unknown model", async () => {
  const model = await createModel({
    id: "transfer-refusal-model",
    name: "Transfer refusal model",
    classes: ["seed"],
  });
  const conflict = await serveCorpusImport(
    model.id,
    request(model.id, ["other"]),
  );
  expect(conflict.status).toBe(409);
  expect(await conflict.json()).toEqual({
    error: {
      code: "conflict",
      message: expect.stringContaining("has classes"),
    },
  });
  const missing = await serveCorpusImport(
    "unknown-transfer-model",
    request("unknown-transfer-model", ["seed"]),
  );
  expect(missing.status).toBe(404);
  expect(await missing.json()).toEqual({
    error: {
      code: "not_found",
      message: "Unknown model: unknown-transfer-model",
    },
  });
});

test("transfer resolves tag names within each model, independently of full corpus imports", async () => {
  for (const model of ["transfer-alpha", "transfer-beta"]) {
    await createModel({ id: model, name: model, classes: ["seed"] });
    for (const tag of ["Spring", model]) {
      const put = await serveCorpusImport(model, request(model, ["seed"], tag));
      expect(put.status).toBe(201);
      expect(await put.json()).toEqual({
        modelId: model,
        tagId: expect.any(String),
      });
      const get = await serveCorpusManifest(model, tag.toUpperCase());
      expect(get.status).toBe(200);
      expect(await get.json()).toMatchObject({ model: { id: model }, tag });
      expect(
        (
          await serveCorpusImport(
            model,
            request(model, ["seed"], tag.toUpperCase()),
          )
        ).status,
      ).toBe(409);
    }
    expect(
      await (await serveCorpusImport(model, request(model, ["seed"]))).json(),
    ).toEqual({ modelId: model, tagId: null });
    expect(await (await serveCorpusManifest(model)).json()).toMatchObject({
      model: { id: model },
      tag: null,
    });
    expect((await serveCorpusManifest(model, "absent")).status).toBe(404);
  }
});

test("transfer validates the URL scope before import", async () => {
  expect((await serveCorpusManifest("bad model")).status).toBe(404);
  expect(
    (await serveCorpusImport("bad model", request("other", []))).status,
  ).toBe(404);
  const invalidTag = await serveCorpusManifest("valid-model", "   ");
  expect(invalidTag.status).toBe(400);
  expect(await invalidTag.json()).toEqual({
    error: { code: "invalid_request", message: expect.any(String) },
  });
  expect(
    (await serveCorpusImport("valid-model", request("other", ["seed"]))).status,
  ).toBe(400);
  expect((await serveCorpusManifest("missing-model", "Spring")).status).toBe(
    404,
  );
});

test("both export endpoints refuse an oversized model corpus before streaming", async () => {
  const model = "oversize-export";
  await createModel({ id: model, name: model, classes: ["seed"] });
  const db = await database();
  await db.execute(sql`with stored as (
    insert into images(id,width,height,bytes,received_at)
    select 'fab1'||lpad(to_hex(n),60,'0'),1,1,1,now() from generate_series(1,${MAX_CORPUS_IMAGES + 1}::int) n returning id
  ) insert into model_samples(model_id,image_id,filename,added_at,split) select ${model},id,'test.avif',now(),'train' from stored`);
  const transfer = await serveCorpusManifest(model);
  expect(transfer.status).toBe(422);
  const message = `Corpus manifest exceeds ${MAX_CORPUS_IMAGES} images`;
  expect(await transfer.json()).toEqual({
    error: { code: "invalid_request", message },
  });
  const handlers = ArchiveRoute.options.server?.handlers as {
    GET: (context: {
      params: { model: string };
      request: Request;
    }) => Promise<Response>;
  };
  const zip = await handlers.GET({
    params: { model },
    request: new Request(`http://localhost/models/${model}/archive`),
  });
  expect(zip.status).toBe(422);
  expect(await zip.text()).toBe(message);
});

test("corpus import maps non-import DomainError subclasses cleanly instead of throwing", async () => {
  const spy = spyOn(corpusPublic, "importCorpus").mockRejectedValueOnce(
    new ClassInvalidError("Invalid class selection"),
  );
  try {
    const response = await serveCorpusImport(
      "valid-model",
      request("valid-model", ["seed"]),
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({
      error: { code: "invalid_request", message: "Invalid class selection" },
    });
  } finally {
    spy.mockRestore();
  }
});

test("model archive uses attachmentResponse headers", async () => {
  const model = "archive-headers-model";
  await createModel({ id: model, name: model, classes: ["seed"] });
  const handlers = ArchiveRoute.options.server?.handlers as {
    GET: (context: {
      params: { model: string };
      request: Request;
    }) => Promise<Response>;
  };
  const zip = await handlers.GET({
    params: { model },
    request: new Request(`http://localhost/models/${model}/archive`),
  });
  expect(zip.status).toBe(200);
  expect(zip.headers.get("Content-Type")).toBe("application/zip");
  expect(zip.headers.get("Cache-Control")).toBe("no-store");
  expect(zip.headers.get("Content-Disposition")).toContain("filename*=UTF-8''");
});
