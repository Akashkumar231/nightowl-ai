import { createLiveModel, functionModel } from "@future-agi/omega-core/testing";

const KEY_LINE = /^- \[([^\]]+)\]/gm;

function textOf(message) {
  if (!message) return "";
  if (typeof message.content === "string") return message.content;
  return message.content.map((part) => (part.type === "text" ? part.text : "")).join("");
}

function lastUserText(request) {
  const users = request.messages.filter((message) => message.role === "user");
  return textOf(users.at(-1));
}

/**
 * The models the two agents run on. With OMEGA_LIVE_MODEL set both use that live model. Without it
 * they use deterministic offline models, so the whole crew runs end to end with no key and no
 * network: the triager picks the first candidates, the reporter restates the facts.
 */
export function buildModels(config) {
  if (config.liveModel) {
    const live = createLiveModel(config.liveModel, { env: config.env });
    return { mode: "live", triage: live, report: live, providers: [live] };
  }
  const triage = functionModel({
    id: "offline-triage",
    respond: (request) => {
      const keys = [...lastUserText(request).matchAll(KEY_LINE)].map((match) => match[1]);
      const picks = keys.slice(0, config.limits.maxHandoffs).map((key) => ({ key, reason: "offline: cheapest first" }));
      return JSON.stringify({ picks });
    }
  });
  const report = functionModel({
    id: "offline-report",
    respond: (request) => `Offline report. ${lastUserText(request).replaceAll("\n", " ").slice(0, 600)}`
  });
  return { mode: "offline", triage, report, providers: [triage, report] };
}
