import { spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const targets = JSON.parse(readFileSync("targets.json", "utf8"));
const valid = (text, limit) =>
  typeof text === "string" && text.trim() && text.length <= limit && !text.includes("\0");

function preview(proposal) {
  if (proposal?.question && Object.keys(proposal).length === 1 && valid(proposal.question, 500)) {
    return { status: "needs_info", comment: proposal.question };
  }
  const { path, before, after, check } = proposal ?? {};
  // Пути берутся только из списка, сформированного доверенным workflow.
  const target = targets.find((file) => file.path === path);
  if (
    !target ||
    Object.keys(proposal).length !== 4 ||
    !valid(before, 3000) ||
    !valid(after, 3000) ||
    !valid(check, 500) ||
    before === after
  ) {
    return { status: "invalid_proposal" };
  }
  const start = target.content.indexOf(before);
  if (start < 0 || start !== target.content.lastIndexOf(before)) {
    return { status: "ambiguous_context" };
  }

  const dir = mkdtempSync("preview-");
  const original = `a/${target.path}`;
  const revised = `b/${target.path}`;
  for (const file of [original, revised]) mkdirSync(dirname(`${dir}/${file}`), { recursive: true });
  writeFileSync(`${dir}/${original}`, target.content);
  writeFileSync(
    `${dir}/${revised}`,
    target.content.replace(before, () => after),
  );

  // Git формирует diff сам. Предложение модели не попадает в командную строку.
  const diff = spawnSync("git", ["diff", "--no-index", "--no-prefix", "--", original, revised], {
    cwd: dir,
    encoding: "utf8",
  });
  if (diff.status !== 1 || !diff.stdout || diff.stdout.length > 12000) {
    return { status: "invalid_diff" };
  }
  const result = spawnSync("git", ["apply", "--check", "--whitespace=error", "-"], {
    cwd: `${dir}/a`,
    input: diff.stdout,
  });
  if (result.status !== 0) return { status: "patch_check_failed" };
  return {
    status: "patch_preview",
    comment: `git apply --check прошёл. Код не запускался, патч не применён.\nПроверка: ${check}\n\n${diff.stdout}`,
  };
}

let result;
try {
  result = preview(JSON.parse(readFileSync("proposal.json", "utf8")));
} catch (error) {
  if (!(error instanceof SyntaxError)) throw error;
  result = { status: "invalid_proposal" };
}
appendFileSync(process.env.GITHUB_OUTPUT, `status=${result.status}\n`);
if (result.comment) {
  appendFileSync(
    process.env.GITHUB_OUTPUT,
    `comment=${Buffer.from(result.comment).toString("base64")}\n`,
  );
} else {
  process.exitCode = 1;
}
