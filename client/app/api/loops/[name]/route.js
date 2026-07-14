import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import { readJson, routeError } from "../../../../lib/api.js";
import { parseLoopFile, serializeLoopFile, validateLoopDefinition } from "../../../../public/model.js";

const loopDirectory = path.join(process.cwd(), ".loopcheck", "loops");

const loopName = async (params) => {
  const { name } = await params;
  return /^[a-z0-9][a-z0-9-]{0,63}$/i.test(name) ? name : null;
};

export async function GET(_request, { params }) {
  try {
    const name = await loopName(params);
    if (!name) return Response.json({ error: "Not found." }, { status: 404 });
    return Response.json(parseLoopFile(await readFile(path.join(loopDirectory, `${name}.yaml`), "utf8")));
  } catch (error) {
    return routeError(error);
  }
}

export async function PUT(request, { params }) {
  try {
    const name = await loopName(params);
    if (!name) return Response.json({ error: "Not found." }, { status: 404 });
    const definition = await readJson(request);
    const validation = validateLoopDefinition(definition);
    if (validation.errors.length) return Response.json(validation, { status: 422 });
    await mkdir(loopDirectory, { recursive: true });
    const target = path.join(loopDirectory, `${name}.yaml`);
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    try {
      await writeFile(temporary, serializeLoopFile(definition));
      await rename(temporary, target);
    } finally {
      await rm(temporary, { force: true });
    }
    return new Response(null, { status: 204 });
  } catch (error) {
    return routeError(error);
  }
}
