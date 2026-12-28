// Adds a CHANGELOG.md entry for a tag.
// Usage: node scripts/changelog/generate.mjs v1.0.0 [--dry-run]
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const MODEL = process.env.CHANGELOG_MODEL || 'claude-sonnet-5-6';
const FILE = 'CHANGELOG.md';
const MAIN_BRANCH = 'main';
const MAX_DIFF_CHARS = 400_000;
const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
const SECTIONS = ['Added', 'Changed', 'Deprecated', 'Removed'];
const GROUPS = ['APIs', 'WebSocket', 'GRAPHQL', 'Panel', 'Docs', 'Others'];

// Files that are never sent to the AI: generated, noisy or secret.
const EXCLUDE = [
  FILE, 'dist/**', '**/node_modules/**', '**/package-lock.json', '**/yarn.lock',
  '**/pnpm-lock.yaml', '**/*.tsbuildinfo', '**/*.snap', '**/*.map',
  '**/migrations/meta/**', '**/.env', '**/.env.*', '**/*.pem', '**/*.key', '**/*.p12',
].map((p) => `:(exclude,glob)${p}`);

const git = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 1024 ** 3, stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const tryGit = (...args) => {
  try { return git(...args); } catch { return null; }
};
const fail = (message) => {
  console.error(`::error::${message}`);
  process.exit(1);
};

function collectChanges(tag) {
  const previous = tryGit('describe', '--tags', '--abbrev=0', '--match', 'v*', `${tag}^`);
  const commits = git(
    'log', '--no-merges', '--invert-grep', '--grep=^docs: changelog for ',
    '--format=- %s%n%w(0,2,2)%b', previous ? `${previous}..${tag}` : tag,
  );
  const range = [previous || EMPTY_TREE, tag, '--', '.', ...EXCLUDE];
  const files = git('diff', '--stat=200', ...range);
  let diff = git('diff', ...range);
  if (diff.length > MAX_DIFF_CHARS) {
    console.log(`::warning::Diff is ${diff.length} characters; only the first ${MAX_DIFF_CHARS} were used. Review this entry.`);
    diff = `${diff.slice(0, MAX_DIFF_CHARS)}\n[diff cut here; use the file list and commits for the rest]`;
  }
  return { previous, commits, files, diff };
}

// Runs Claude Code, which signs in with CLAUDE_CODE_OAUTH_TOKEN (your Claude plan)
// or with ANTHROPIC_API_KEY (pay as you go) if that is set instead.
function askClaude(tag, { previous, commits, files, diff }) {
  const list = {
    type: 'array',
    items: {
      type: 'object',
      properties: { group: { type: 'string', enum: GROUPS }, text: { type: 'string' } },
      required: ['group', 'text'],
      additionalProperties: false,
    },
  };
  const keys = SECTIONS.map((s) => s.toLowerCase());
  const schema = {
    type: 'object',
    properties: Object.fromEntries(keys.map((k) => [k, list])),
    required: keys,
    additionalProperties: false,
  };
  const prompt = `Write the changelog entry for this release.\n\nRelease: ${tag}\n` +
    `Previous release: ${previous || 'none, this is the first release'}\n\n` +
    `<commits>\n${commits}\n</commits>\n\n<files>\n${files}\n</files>\n\n<diff>\n${diff}\n</diff>`;

  // No tools, and an empty working folder: Claude only sees the text above.
  const run = spawnSync('claude', [
    '-p', '--model', MODEL, '--output-format', 'json', '--json-schema', JSON.stringify(schema),
    '--system-prompt-file', fileURLToPath(new URL('./prompt.md', import.meta.url)),
    '--tools', '', '--strict-mcp-config', '--no-session-persistence',
  ], {
    input: prompt, encoding: 'utf8', cwd: mkdtempSync(join(tmpdir(), 'changelog-')),
    maxBuffer: 1024 ** 3, timeout: 600_000,
  });
  if (run.error) fail(`Could not run Claude Code: ${run.error.message}`);

  let reply;
  try { reply = JSON.parse(run.stdout); } catch {
    fail(`Claude Code failed: ${(run.stderr || run.stdout).trim().slice(0, 500)}`);
  }
  if (reply.is_error || !reply.structured_output) {
    fail(`Claude returned no entry: ${String(reply.result || reply.subtype).slice(0, 500)}`);
  }
  return reply.structured_output;
}

// Warns when the entry names an endpoint whose path is not in the code.
function checkRoutes(tag, text, diff) {
  for (const [, route] of text.matchAll(/\b(?:GET|POST|PUT|PATCH|DELETE)\b[\s`-]*(\/[\w\-/:{}.]*)/g)) {
    const missing = route.split('/')
      .map((part) => part.replace(/[.`]+$/, ''))
      .filter((part) => part && !/^[:{]/.test(part))
      .some((part) => !diff.includes(part) && tryGit('grep', '-qF', '-e', part, tag, '--', 'src') === null);
    if (missing) console.log(`::warning::Please check this route, it was not found in the code: ${route}`);
  }
}

function render(tag, date, changes) {
  const lines = [`## [${tag}] - ${date}`, ''];
  for (const section of SECTIONS) {
    const items = changes[section.toLowerCase()];
    if (!items.length) continue;
    lines.push(`### ${section}`, '');
    for (const group of GROUPS) {
      const inGroup = items.filter((item) => item.group === group);
      if (!inGroup.length) continue;
      lines.push(`- [${group}]`, ...inGroup.map((item) => `  - ${item.text.replace(/\s+/g, ' ').trim()}`));
    }
    lines.push('');
  }
  if (lines.length === 2) lines.push('No notable changes.', '');
  return lines.join('\n');
}

function insert(changelog, entry) {
  // Goes above the newest version, so notes under [Unreleased] stay there.
  const newest = /^ *## \[(?!Unreleased\])/im.exec(changelog);
  if (!newest) return `${changelog.trimEnd()}\n\n${entry}`;
  return `${changelog.slice(0, newest.index)}${entry}\n${changelog.slice(newest.index)}`;
}

const dryRun = process.argv.includes('--dry-run');
const tag = process.argv.slice(2).find((arg) => !arg.startsWith('--'));

if (!tag || !/^v\d+\.\d+\.\d+/.test(tag)) fail('Give a version tag such as v1.0.0.');
if (!tryGit('rev-parse', '--verify', `refs/tags/${tag}`)) fail(`Tag ${tag} does not exist.`);
if (!dryRun && tryGit('merge-base', '--is-ancestor', tag, 'HEAD') === null) {
  fail(`Tag ${tag} is not on ${MAIN_BRANCH}. Merge the PR first, then tag ${MAIN_BRANCH}.`);
}

const changelog = existsSync(FILE)
  ? readFileSync(FILE, 'utf8')
  : '# Changelog\n\nAll notable changes to this project will be documented in this file.\n\n## [Unreleased]\n';
if (changelog.includes(`## [${tag}]`)) {
  console.log(`${tag} is already in ${FILE}.`);
  process.exit(0);
}
if (process.env.CI && !process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) {
  fail('CLAUDE_CODE_OAUTH_TOKEN is not set. Add it as a GitHub Actions secret.');
}

const input = collectChanges(tag);
console.log(`Comparing ${input.previous || 'the start of the project'} with ${tag}`);
const date = git('for-each-ref', '--format=%(creatordate:short)', `refs/tags/${tag}`);
const entry = render(tag, date, askClaude(tag, input));
checkRoutes(tag, entry, input.diff);
console.log(`\n${entry}`);
if (!dryRun) writeFileSync(FILE, insert(changelog, entry));
