export const jsonError = (message, status) => Response.json({ error: message }, { status });

export const readJson = async (request) => {
  const body = await request.text();
  if (body.length > 1_000_000) throw new Error("Request body is too large.");
  return JSON.parse(body);
};

export const routeError = (error) => {
  if (error.code === "ENOENT") return jsonError("Not found.", 404);
  if (error instanceof SyntaxError) return jsonError("Invalid JSON.", 400);
  return jsonError(error.message, 500);
};
