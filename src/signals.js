const TEST_PATH = /(^|\/)(test|tests|spec|specs|__tests__|e2e)\/|[._-](test|spec)\.[a-z]+$|_test\.(go|py|rb)$|(^|\/)test_[^/]+\.py$/i;
const ONE_OFF_PATH = /(^|\/)(scripts?\/(support|oneoff|one-off|ops|fix|data)|lib\/tasks\/(support|oneoff|data)|backfills?|data[-_]?fix(es)?|one[-_]?off)/i;
const ONE_OFF_FILE = /\.rake$|(^|\/)scripts?\/[^/]+\.(rb|py|js|ts|sh|sql)$/i;
const MIGRATION_PATH = /(^|\/)(db\/migrate|migrations?|alembic\/versions|prisma\/migrations|flyway)\/|\.sql$/i;
const CI_PATH = /(^|\/)(\.github\/workflows|\.circleci|\.gitlab-ci\.yml|Jenkinsfile|Dockerfile|docker-compose[^/]*\.ya?ml|Makefile|\.buildkite)/i;
const DEPS_PATH = /(^|\/)(package(-lock)?\.json|yarn\.lock|pnpm-lock\.yaml|Gemfile(\.lock)?|requirements[^/]*\.txt|poetry\.lock|pyproject\.toml|go\.(mod|sum)|Cargo\.(toml|lock)|composer\.(json|lock))$/;
const CONFIG_PATH = /(^|\/)(\.env[^/]*|config\/|terraform\/|k8s\/|helm\/|charts\/|infra\/)|\.tf$/i;
const DOC_PATH = /\.(md|mdx|txt|rst|adoc)$|(^|\/)docs?\//i;

const WRITE_CODE = /\b(update_all|delete_all|destroy_all|update_columns?|update_attribute|insert_all|upsert_all|deleteMany|updateMany|bulkWrite|bulk_write|DELETE\s+FROM|UPDATE\s+\w+\s+SET|INSERT\s+INTO|MERGE\s+INTO)\b/i;
const RB_WRITE = /\.(destroy|save|update)!?(\(|\s|$)/;
const PY_WRITE = /\.(save|delete)\(\)|\.objects\..*\.(update|delete)\(/;
const ormWrite = (file, line) => (/\.(rb|rake)$/i.test(file) && RB_WRITE.test(line)) || (/\.py$/i.test(file) && PY_WRITE.test(line));
const DESTRUCTIVE_SQL = /\b(DROP\s+(TABLE|COLUMN|INDEX|DATABASE)|TRUNCATE\s+(TABLE\s+)?\w+|ALTER\s+TABLE\s+\w+\s+DROP)\b|\b(drop|truncate)\s+table\b|\b(remove_column|drop_table|rename_column|change_column|op\.drop_\w+)\b/;
const MONEY = /\b(invoice|payment|billing|refund|charge|price|pricing|fee|fees|currency|amount_cents|stripe|payout|ledger|tax)\b/i;
const AUTH = /\b(password|passwd|jwt|oauth2?|csrf|cors|saml|sso|acl|authoriz\w*|permissions?|access_token|refresh_token|id_token|api_key|bcrypt|hmac|signing_key)\b/i;
const AUTH_PATH = /(^|\/)(auth|oauth|login|logout|sessions?|permissions?|security|sso|iam)(\/|\.|_|-)/i;
const SECRET = /(AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----|xox[baprs]-[0-9A-Za-z-]{10,}|gh[pousr]_[0-9A-Za-z]{30,}|sk-[A-Za-z0-9_-]{20,}|(api[_-]?key|secret|password)\s*[:=]\s*["'][^"'\s]{12,}["'])/i;

export const SIGNAL_INFO = {
  one_off_task: "adds a one-off script or task",
  prod_write: "added code writes or deletes stored records",
  schema_migration: "changes the database schema",
  destructive_sql: "drops, truncates or renames schema objects",
  no_tests: "changes code without touching any test",
  money: "touches money: invoices, fees, prices or payments",
  auth: "touches auth, sessions, tokens or permissions",
  possible_secret: "added lines look like a secret or key",
  build_or_ci: "changes build, CI or container files",
  deps: "changes dependencies or lockfiles",
  config_infra: "changes config, env or infrastructure",
  large_change: "large diff",
  deletes_files: "deletes files",
  docs_only: "documentation only",
};

export function addedLines(patch) {
  return (patch || "").split("\n").filter(l => l.startsWith("+") && !l.startsWith("+++")).map(l => l.slice(1));
}

export function computeSignals(pr) {
  const files = pr.files || [];
  const names = files.map(f => f.filename);
  const added = files.flatMap(f => addedLines(f.patch).map(line => ({ file: f.filename, line })));
  const codeFiles = files.filter(f => !DOC_PATH.test(f.filename));
  const hits = {};
  const hit = (k, why) => { (hits[k] ||= []).push(why); };

  files.forEach(f => {
    if (ONE_OFF_PATH.test(f.filename) || (f.status === "added" && ONE_OFF_FILE.test(f.filename) && !TEST_PATH.test(f.filename))) hit("one_off_task", f.filename);
    if (MIGRATION_PATH.test(f.filename)) hit("schema_migration", f.filename);
    if (CI_PATH.test(f.filename)) hit("build_or_ci", f.filename);
    if (DEPS_PATH.test(f.filename)) hit("deps", f.filename);
    if (CONFIG_PATH.test(f.filename)) hit("config_infra", f.filename);
    if (f.status === "removed") hit("deletes_files", f.filename);
  });

  added.forEach(({ file, line }) => {
    if (TEST_PATH.test(file)) return;
    if (SECRET.test(line)) hit("possible_secret", `${file}: (redacted)`);
    if (DOC_PATH.test(file)) return;
    if (WRITE_CODE.test(line) || ormWrite(file, line)) hit("prod_write", `${file}: ${line.trim().slice(0, 100)}`);
    if (DESTRUCTIVE_SQL.test(line)) hit("destructive_sql", `${file}: ${line.trim().slice(0, 100)}`);
  });

  const haystack = [pr.title, ...names, ...added.filter(a => !TEST_PATH.test(a.file)).map(a => a.line)].join("\n");
  const money = haystack.match(MONEY);
  if (money) hit("money", money[0]);
  const authPath = names.find(n => AUTH_PATH.test(n));
  const auth = authPath || (haystack.match(AUTH) || [])[0];
  if (auth) hit("auth", auth);

  const touchesTests = names.some(n => TEST_PATH.test(n));
  if (codeFiles.length && !touchesTests && !codeFiles.every(f => DEPS_PATH.test(f.filename) || CI_PATH.test(f.filename))) hit("no_tests", `${codeFiles.length} code files, 0 test files`);
  if (files.length && !codeFiles.length) hit("docs_only", `${files.length} files`);
  const size = (pr.additions || 0) + (pr.deletions || 0);
  if (size > 600 || (pr.changed_files || files.length) > 25) hit("large_change", `+${pr.additions} −${pr.deletions} in ${pr.changed_files || files.length} files`);

  return { signals: Object.keys(hits), evidence: hits };
}
