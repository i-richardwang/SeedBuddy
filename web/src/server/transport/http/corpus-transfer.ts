import {
  CorpusImportInvalidError,
  CorpusManifestTooLargeError,
  TagConflictError,
} from "../../../domain/corpus/errors";
import {
  corpusManifestSchema,
  encodeCorpusManifest,
  MAX_CORPUS_MANIFEST_BYTES,
} from "../../../domain/corpus/manifest";
import { tagNameSchema } from "../../../domain/corpus/schema";
import { DomainError } from "../../../domain/errors";
import { resourceIdSchema } from "../../../domain/identifiers/schema";
import { importCorpus, readCorpusManifest } from "../../corpus/public";
import { domainErrorResponse, httpFailure } from "./failure";
import { exactLengthBody } from "./upload-body";

async function manifestBody(request: Request): Promise<unknown | Response> {
  const bytes = await exactLengthBody(request, MAX_CORPUS_MANIFEST_BYTES);
  if (bytes instanceof Response) return bytes;
  try {
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    return httpFailure("The body is not JSON", 400);
  }
}

export async function serveCorpusManifest(
  model: string,
  tag: string | null = null,
): Promise<Response> {
  if (!resourceIdSchema.safeParse(model).success)
    return httpFailure("Not found", 404);
  const scope = tagNameSchema.nullable().safeParse(tag);
  if (!scope.success) return httpFailure("Invalid tag name", 400);
  try {
    const manifest = await readCorpusManifest(model, scope.data ?? undefined);
    if (!manifest) return httpFailure("Not found", 404);
    return new Response(encodeCorpusManifest(manifest), {
      headers: { "content-type": "application/json" },
    });
  } catch (error) {
    if (error instanceof CorpusManifestTooLargeError) {
      return httpFailure(error.message, 422);
    }
    throw error;
  }
}

export async function serveCorpusImport(
  model: string,
  request: Request,
  actor?: string,
): Promise<Response> {
  if (!resourceIdSchema.safeParse(model).success)
    return httpFailure("Not found", 404);
  const body = await manifestBody(request);
  if (body instanceof Response) return body;
  const parsed = corpusManifestSchema.safeParse(body);
  if (!parsed.success) {
    return httpFailure(
      `Not a corpus manifest: ${parsed.error.issues
        .map((issue) => `${issue.path.join(".")} ${issue.message}`)
        .join("; ")}`,
      400,
    );
  }
  if (parsed.data.model.id !== model) {
    return httpFailure("The manifest describes another model", 400);
  }
  try {
    const receipt = await importCorpus(parsed.data, true, actor);
    return Response.json(receipt, { status: 201 });
  } catch (error) {
    // [PROD-COMPAT] Live clients and corpus-transfer tests expect 409 for invalid corpus imports.
    if (
      error instanceof CorpusImportInvalidError ||
      error instanceof TagConflictError
    ) {
      return httpFailure(error.message, 409);
    }
    if (error instanceof DomainError) {
      return domainErrorResponse(error);
    }
    throw error;
  }
}
