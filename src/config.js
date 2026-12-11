import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
export const EXAMPLE_CONFIG = join(ROOT, "gate.config.example.json");

export function loadConfig(path) {
  const base = JSON.parse(readFileSync(EXAMPLE_CONFIG, "utf8"));
  const file = path || "gate.config.json";
  if (!existsSync(file)) {
    if (path) throw new Error(`Config file not found: ${path}`);
    return { ...base, repos: [] };
  }
  const user = JSON.parse(readFileSync(file, "utf8"));
  return {
    ...base,
    ...user,
    detect: { ...base.detect, ...(user.detect || {}) },
    llm: { ...base.llm, ...(user.llm || {}) },
    thresholds: { ...base.thresholds, ...(user.thresholds || {}) },
  };
}
