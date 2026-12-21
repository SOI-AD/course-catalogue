// Checks catalogue entries. Entry files are untrusted data: they are parsed, never executed.
// Usage: node scripts/check.mjs ENTRIES_DIR [BASE_DIR] [OUTPUT_FILE]
//   ENTRIES_DIR  folder holding courses/*.json to check
//   BASE_DIR     the approved catalogue; its versions may not change, except to be withdrawn
//   OUTPUT_FILE  gets "repository commit" lines for the versions that still need validating
import { lstatSync, readdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";

const [dir = ".", base, output] = process.argv.slice(2);
const token = process.env.GITHUB_TOKEN;
const problems = [];
const pending = [];
const SHA = /^[0-9a-f]{40}$/;
const NAME = /^SOI-AD\/[A-Za-z0-9._-]{1,100}$/;
const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

const keys = (o, wanted) =>
  o !== null &&
  typeof o === "object" &&
  !Array.isArray(o) &&
  Object.keys(o).sort().join() === [...wanted].sort().join();

async function api(path) {
  const r = await fetch("https://api.github.com/" + path, {
    headers: {
      accept: "application/vnd.github+json",
      "user-agent": "kgpractica-catalogue",
      ...(token ? { authorization: "Bearer " + token } : {}),
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (r.status === 404 || r.status === 422) return null;
  if (!r.ok) throw new Error(`GitHub answered ${r.status} for ${path}`);
  return r.json();
}

function read(folder, file) {
  const path = join(folder, "courses", file);
  const info = lstatSync(path);
  if (!info.isFile() || info.size > 100_000) throw new Error("not a small regular file");
  return JSON.parse(readFileSync(path, "utf8"));
}

/** Shape only, so later checks can trust every field. Returns a problem or null. */
function shape(e, file) {
  if (!keys(e, ["schema", "repository", "repository_id", "content_id", "title", "creator", "versions"]))
    return "has missing or unknown fields";
  if (e.schema !== 1) return "has an unknown schema";
  if (typeof e.repository !== "string" || !NAME.test(e.repository)) return "is not an SOI-AD repository";
  if (file !== e.repository.slice("SOI-AD/".length) + ".json") return "must be named after its repository";
  if (!Number.isSafeInteger(e.repository_id)) return "has no repository_id";
  if (typeof e.content_id !== "string" || !/^[a-z0-9][a-z0-9-]{0,127}$/.test(e.content_id)) return "has a bad content_id";
  if (typeof e.title !== "string" || !e.title.trim() || e.title.length > 200) return "has a bad title";
  if (!keys(e.creator, ["login", "id"]) || typeof e.creator.login !== "string" || !Number.isSafeInteger(e.creator.id))
    return "has a bad creator";
  if (!Array.isArray(e.versions) || !e.versions.length || e.versions.length > 500) return "has no versions";
  const seen = new Set();
  for (const v of e.versions) {
    if (!keys(v, ["version", "commit", "tree", "status"])) return "has a version with missing or unknown fields";
    if (typeof v.version !== "string" || !VERSION.test(v.version) || seen.has(v.version)) return "has a bad or repeated version";
    if (typeof v.commit !== "string" || !SHA.test(v.commit) || typeof v.tree !== "string" || !SHA.test(v.tree))
      return `has a bad commit for ${v.version}`;
    if (v.status !== "verified" && v.status !== "withdrawn") return `has a bad status for ${v.version}`;
    seen.add(v.version);
  }
  return null;
}

const list = (folder) =>
  readdirSync(join(folder, "courses"))
    .filter((f) => f !== ".gitkeep")
    .sort();
const files = list(dir);
const contentIds = new Map();
for (const file of files) {
  const fail = (text) => problems.push(`courses/${JSON.stringify(file).slice(1, -1)} ${text}`);
  let entry;
  try {
    entry = read(dir, file);
  } catch {
    fail("is not readable JSON");
    continue;
  }
  const bad = shape(entry, file);
  if (bad) {
    fail(bad);
    continue;
  }
  if (contentIds.has(entry.content_id)) fail(`uses the same content_id as ${contentIds.get(entry.content_id)}`);
  contentIds.set(entry.content_id, file);

  const approved = base && existsSync(join(base, "courses", file)) ? read(base, file) : null;
  if (approved) {
    for (const k of ["repository_id", "content_id"]) if (approved[k] !== entry[k]) fail(`may not change ${k}`);
    if (JSON.stringify(approved.creator) !== JSON.stringify(entry.creator)) fail("may not change the creator");
    for (const old of approved.versions) {
      const now = entry.versions.find((v) => v.version === old.version);
      if (!now) fail(`may not remove ${old.version}; withdraw it instead`);
      else if (now.commit !== old.commit || now.tree !== old.tree) fail(`may not change ${old.version}`);
    }
  }
  const fresh = entry.versions.filter(
    (v) =>
      v.status === "verified" &&
      !approved?.versions.some((o) => o.version === v.version && o.status === "verified"),
  );
  if (!fresh.length) continue;

  const path = "repos/" + entry.repository;
  const repo = await api(path);
  if (!repo || repo.id !== entry.repository_id) fail("does not match the repository on GitHub");
  else if (repo.private || repo.fork) fail("must be public and not a fork");
  else
    for (const v of fresh) {
      const commit = await api(`${path}/commits/${v.commit}`);
      const tagged = await api(`${path}/commits/${encodeURIComponent("refs/tags/v" + v.version)}`);
      const file = await api(`${path}/contents/manifest.json?ref=${v.commit}`);
      let manifest = null;
      try {
        manifest = JSON.parse(Buffer.from(file?.content ?? "", "base64").toString("utf8"));
      } catch {
        // Reported below.
      }
      if (commit?.sha !== v.commit || commit.commit.tree.sha !== v.tree) fail(`${v.version}: commit or tree not found`);
      else if (tagged?.sha !== v.commit) fail(`${v.version}: tag v${v.version} does not point to this commit`);
      else if (manifest?.content_id !== entry.content_id || manifest?.content_version !== v.version)
        fail(`${v.version}: the course manifest names another course or version`);
      else pending.push(`${entry.repository} ${v.commit}`);
    }
}
if (base)
  for (const file of list(base))
    if (!files.includes(file)) problems.push(`courses/${file} may not be deleted; withdraw its versions instead`);

if (output) writeFileSync(output, pending.map((p) => p + "\n").join(""));
for (const p of problems) console.log("::error::" + p.replace(/[\r\n%]/g, " "));
console.log(`${files.length} courses, ${pending.length} new versions, ${problems.length} problems`);
process.exitCode = problems.length ? 1 : 0;
