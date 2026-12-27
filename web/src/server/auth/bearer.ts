export function bearerToken(request: Request): string | null {
  const authorization = request.headers.get("authorization") ?? "";
  const match = /^bearer\s+(.+)$/i.exec(authorization.trim());
  return match ? match[1]!.trim() || null : null;
}
