import { expect, test } from "bun:test";

import { imageRefSchema } from "../../../domain/images/schema";
import { parseHttpJson } from "../../../lib/http/json";
import { issueApiKey } from "../../auth/api-keys";
import {
  apiKeyHeaders,
  authorizeMcpClient,
  signInAs,
} from "../../testing/auth";
import { imageBytes } from "../../testing/images";
import {
  handleCanonicalImageUpload,
  handleImageUpload,
  serveImageUpload,
} from "./image-upload";

test("agent image uploads use structured errors while transfer uploads return the same envelope", async () => {
  const { user } = await signInAs("member");
  const key = await issueApiKey(user.id, {
    name: "Image upload",
    scopes: ["experiments"],
    expiresInDays: null,
  });
  const headers = apiKeyHeaders(key.secret);
  headers.set("content-length", "3");
  const request = () =>
    new Request("http://localhost/upload", {
      method: "POST",
      headers,
      body: "bad",
    });
  const agent = await handleImageUpload(request());
  expect(agent.status).toBe(400);
  expect(await agent.json()).toEqual({
    error: {
      code: "invalid_request",
      message: "The file must contain a JPEG, PNG, or TIFF image",
    },
  });
  const transfer = await handleCanonicalImageUpload("a".repeat(64), request());
  expect(transfer.status).toBe(400);
  expect(await transfer.json()).toEqual({
    error: {
      code: "invalid_request",
      message: `The bytes do not hash to ${"a".repeat(64)}`,
    },
  });
});

test("browser upload displays the actual refusal through its JSON parser", async () => {
  const response = await handleImageUpload(
    new Request("http://localhost/api/images", {
      method: "POST",
      headers: { "content-length": "3" },
      body: "bad",
    }),
  );
  const text = await response.text();
  expect(response.status).toBe(400);
  expect(JSON.parse(text)).toEqual({
    error: {
      code: "invalid_request",
      message: "The file must contain a JPEG, PNG, or TIFF image",
    },
  });
  expect(() => parseHttpJson(text, response.status, imageRefSchema)).toThrow(
    "The file must contain a JPEG, PNG, or TIFF image",
  );
});

test("image uploads accept an experiments OAuth bearer and refuse an annotation-only bearer", async () => {
  const { headers } = await signInAs("member");
  const bytes = await imageBytes("oauth-upload");
  for (const scope of ["experiments", "annotation"] as const) {
    const { accessToken } = await authorizeMcpClient(headers, { scope });
    const response = await serveImageUpload(
      new Request(`${process.env.BETTER_AUTH_URL}/api/images`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${accessToken}`,
          "content-length": String(bytes.length),
        },
        body: bytes,
      }),
    );
    expect(response.status).toBe(scope === "annotation" ? 403 : 200);
    if (response.ok)
      expect(await response.json()).toMatchObject({
        digest: expect.any(String),
      });
  }
});
