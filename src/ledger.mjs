import { join } from "node:path";
import { readJson, writeJsonAtomic } from "./files.mjs";

const DAY_MS = 86_400_000;

/**
 * A durable record of which issues were handed to Tirion, kept in state/handoff-ledger.json.
 * It stops the crew handing the same issue over again every night while Tirion works on it.
 *
 * It is a plain atomic JSON file rather than omega-memory's FileMemoryStore: that store takes a
 * lock through a symlink, which Windows refuses without Developer Mode or elevation.
 */
export function openLedger(stateDir) {
  const file = join(stateDir, "handoff-ledger.json");
  const load = () => readJson(file) ?? { handoffs: [] };
  return {
    /** Issue keys handed over within the last `days` days. */
    async recentKeys(days, now = new Date()) {
      const cutoff = now.getTime() - days * DAY_MS;
      return new Set(
        load()
          .handoffs.filter((entry) => new Date(entry.at).getTime() >= cutoff)
          .map((entry) => entry.key)
      );
    },
    async record(issueKey, epoch, now = new Date()) {
      const ledger = load();
      if (ledger.handoffs.some((entry) => entry.key === issueKey && entry.epoch === epoch)) return;
      ledger.handoffs.push({ key: issueKey, epoch, at: now.toISOString() });
      writeJsonAtomic(file, ledger);
    }
  };
}
