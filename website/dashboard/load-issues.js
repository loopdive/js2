/** Reads the issue files the dashboard's board shows. */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

function getTrackedMarkdownFiles(projectRoot) {
  try {
    return new Set(
      execFileSync("git", ["ls-files", "plan/issues"], {
        cwd: projectRoot,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
      })
        .split("\n")
        .map((file) => file.trim())
        .filter((file) => file.endsWith(".md"))
        .map((file) => join(projectRoot, file)),
    );
  } catch {
    return null;
  }
}

function isIssueFileName(name) {
  return /^\d+[a-z]?(?:-.+)?\.md$/i.test(name);
}

export function walkFiles(root) {
  if (!existsSync(root)) return [];
  const out = [];
  for (const name of readdirSync(root)) {
    const file = join(root, name);
    const stat = statSync(file);
    if (stat.isDirectory()) {
      out.push(...walkFiles(file));
    } else {
      out.push(file);
    }
  }
  return out;
}

// ── Frontmatter parser ───────────────────────────────────────
export function parseFrontmatter(text) {
  const m = text.match(/^---\n([\s\S]*?)\n---/);
  if (!m) return {};
  const obj = {};
  for (const line of m[1].split("\n")) {
    const idx = line.indexOf(":");
    if (idx < 0) continue;
    const key = line.slice(0, idx).trim();
    let val = line.slice(idx + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'")))
      val = val.slice(1, -1);
    if (val.startsWith("[") && val.endsWith("]"))
      val = val
        .slice(1, -1)
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    obj[key] = val;
  }
  return obj;
}

function extractTitle(text) {
  const m = text.match(/^#\s+.*?—\s*(.+)$/m) || text.match(/^#\s+(.+)$/m);
  return m ? m[1].trim() : "Untitled";
}

// ── Load issues ──────────────────────────────────────────────
function normalizeIssueStatus(rawStatus) {
  const status = String(rawStatus || "").trim();
  if (status === "in_progress") return "in-progress";
  if (status === "review" || status === "in-review" || status === "in_review") return "in-review";
  if (status) return status;
  return "ready";
}

// When the same issue ID appears in multiple sprint snapshot directories
// (e.g. a done issue in sprints/42/ and a carry-forward in sprints/45/),
// prefer the version with the highest-priority status so that done issues
// don't show up as "ready" in a later sprint's board.
const STATUS_PRIORITY = {
  done: 0,
  "wont-fix": 1,
  blocked: 2,
  "in-review": 3,
  "in-progress": 4,
  ready: 5,
  deferred: 6,
  backlog: 7,
};
function issueStatusPriority(status) {
  return STATUS_PRIORITY[status] ?? 8;
}

/** Every issue below `plan/issues` of the project, one entry per id, newest id first. */
export function loadIssues(projectRoot) {
  const trackedFiles = getTrackedMarkdownFiles(projectRoot);
  const raw = walkFiles(join(projectRoot, "plan/issues"))
    .filter((file) => isIssueFileName(file.split("/").pop()))
    .filter((file) => !trackedFiles || trackedFiles.has(file))
    .map((file) => {
      const text = readFileSync(file, "utf-8");
      const f = file.split("/").pop();
      const fm = parseFrontmatter(text);
      const id = String(fm.id || f.replace(".md", ""));
      const title = fm.title || extractTitle(text);
      // Sprint membership: prefer explicit `sprint:` frontmatter, but fall
      // back to the parent directory name. The repo convention is that an
      // issue file at `plan/issues/sprints/<N>/<id>-…md` belongs to sprint
      // <N>, even when the frontmatter omits the field. (The dashboard
      // previously dropped 55+ sprint-47 issues that didn't have an explicit
      // `sprint:` line — that's the root cause behind "sprint shows only one
      // ticket" reports.)
      const dirSegments = file.split("/");
      const sprintsIdx = dirSegments.lastIndexOf("sprints");
      const sprintFromDir =
        sprintsIdx >= 0 && sprintsIdx + 1 < dirSegments.length - 1 ? dirSegments[sprintsIdx + 1] : "";
      const slug = f.replace(".md", "");
      return {
        id,
        title,
        slug,
        priority: fm.priority || "medium",
        feasibility: fm.feasibility || "",
        depends_on: fm.depends_on || [],
        goal: fm.goal || "",
        status: normalizeIssueStatus(fm.status),
        // Live work is filed without a sprint as often as with `sprint: current` (#2751).
        sprint: fm.sprint || sprintFromDir || "current",
        completed: fm.completed || "",
      };
    });

  // Deduplicate by ID — same issue can appear in multiple sprint snapshot dirs.
  // Keep the copy with the highest-priority status (done beats ready/deferred).
  const byId = new Map();
  for (const issue of raw) {
    const existing = byId.get(issue.id);
    if (!existing || issueStatusPriority(issue.status) < issueStatusPriority(existing.status)) {
      byId.set(issue.id, issue);
    }
  }
  return [...byId.values()].sort((a, b) => String(b.id).localeCompare(String(a.id), undefined, { numeric: true })); // newest first
}

/** Newest completion first. The sort is stable, so loadIssues' order (newest id first) breaks ties. */
export const compareCompletion = (a, b) => b.completed.localeCompare(a.completed);
