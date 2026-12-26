// node_modules/@openchamber/sdk/dist/scrollbar-style.js
var GUEST_SCROLLING_ATTRIBUTE = "data-oc-scrolling";
var GUEST_SCROLLBAR_CSS = `
:root {
  /* Quiet at rest like the app's own thumbs; hover gives a clear grab target. */
  --oc-scrollbar-thumb: color-mix(in srgb, var(--oc-muted, currentColor) 18%, transparent);
  --oc-scrollbar-thumb-hover: color-mix(in srgb, var(--oc-muted, currentColor) 36%, transparent);
  scrollbar-gutter: stable;
}
* {
  scrollbar-width: thin;
  scrollbar-color: transparent transparent;
}
:hover, [${GUEST_SCROLLING_ATTRIBUTE}] {
  scrollbar-color: var(--oc-scrollbar-thumb) transparent;
}
/* Chromium's standard scrollbar properties otherwise override its pseudo-elements. */
@supports selector(::-webkit-scrollbar) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-width: auto; scrollbar-color: auto; }
  ::-webkit-scrollbar { width: 6px; height: 6px; background: transparent; }
  ::-webkit-scrollbar-track { background: transparent; }
  ::-webkit-scrollbar-thumb {
    background: transparent;
    border-radius: 999px;
    min-width: 24px;
    min-height: 24px;
  }
  :hover::-webkit-scrollbar-thumb, [${GUEST_SCROLLING_ATTRIBUTE}]::-webkit-scrollbar-thumb { background: var(--oc-scrollbar-thumb); }
  ::-webkit-scrollbar-thumb:hover { background: var(--oc-scrollbar-thumb-hover); }
  ::-webkit-scrollbar-corner { background: transparent; }
  ::-webkit-scrollbar-button { display: none; width: 0; height: 0; }
}
@media (forced-colors: active) {
  *, :hover, [${GUEST_SCROLLING_ATTRIBUTE}] { scrollbar-color: auto; }
  ::-webkit-scrollbar-thumb, ::-webkit-scrollbar-thumb:hover { background: CanvasText; }
}
`;
function installGuestScrollbarActivity(doc) {
  const root = doc.documentElement;
  if (root.hasAttribute("data-oc-scrollbar-activity"))
    return;
  root.setAttribute("data-oc-scrollbar-activity", "");
  const timers = new WeakMap;
  doc.addEventListener("scroll", (event) => {
    const target = event.target === doc ? root : event.target;
    if (!(target instanceof Element))
      return;
    if (!target.hasAttribute("data-oc-scrolling"))
      target.setAttribute("data-oc-scrolling", "");
    const pending = timers.get(target);
    if (pending !== undefined)
      clearTimeout(pending);
    timers.set(target, setTimeout(() => {
      timers.delete(target);
      target.removeAttribute("data-oc-scrolling");
    }, 1000));
  }, { capture: true, passive: true });
}
var GUEST_SCROLLBAR_SCRIPT = `(${installGuestScrollbarActivity.toString()})(document);`;
// node_modules/@openchamber/sdk/dist/manifest.js
var GUEST_PROVIDER_LOGO_BYTES_MAX = 1024 * 1024;
var TRACKER_URL_TOKENS = ["{id}", "{segment}", "{segments+}"];
var TRACKER_URL_TOKEN_SET = new Set(TRACKER_URL_TOKENS);
// node_modules/@openchamber/sdk/dist/session-events.js
var GUEST_SESSION_EVENT_TYPES = [
  "turn-finished",
  "turn-failed",
  "permission-asked",
  "question-asked",
  "turn-started",
  "session-created",
  "session-archived",
  "session-deleted"
];
var SESSION_EVENTS_PATH = "/session-events";
var SESSION_EVENTS_WIRE_VERSION = 1;
var SESSION_EVENTS_IDLE_MS = 10 * 60000;
var EVENT_TYPES = new Set(GUEST_SESSION_EVENT_TYPES);
var isGuestSessionEventType = (value) => EVENT_TYPES.has(value);
var readSessionEventRequest = (body) => {
  let wire;
  try {
    const parsed = JSON.parse(body);
    if (Object(parsed) !== parsed || parsed === null)
      return null;
    wire = parsed;
  } catch {
    return null;
  }
  const { v, requestId, event, content } = wire;
  if (v !== SESSION_EVENTS_WIRE_VERSION)
    return null;
  if (String(requestId) !== requestId || requestId.length === 0)
    return null;
  if (Object(event) !== event || event === undefined)
    return null;
  const { id, type, at, session, project, linked, permission, question } = event;
  if (String(id) !== id || id.length === 0)
    return null;
  if (String(type) !== type || !isGuestSessionEventType(type))
    return null;
  if (!Number.isFinite(at))
    return null;
  if (Object(session) !== session || session === undefined)
    return null;
  const sessionId = session.id;
  if (String(sessionId) !== sessionId || sessionId.length === 0)
    return null;
  const parentId = session.parentId;
  if (parentId !== null && (String(parentId) !== parentId || parentId.length === 0))
    return null;
  if (Object(project) !== project || project === undefined)
    return null;
  const directory = project.directory;
  if (directory !== null && (String(directory) !== directory || directory.length === 0))
    return null;
  if (!Array.isArray(linked))
    return null;
  const request = {
    v: SESSION_EVENTS_WIRE_VERSION,
    requestId,
    event: { id, type, at: Number(at), session: { id: sessionId, parentId }, project: { directory }, linked }
  };
  if (permission !== undefined) {
    if (Object(permission) !== permission)
      return null;
    const permissionRequestId = permission.requestId;
    if (String(permissionRequestId) !== permissionRequestId || permissionRequestId.length === 0)
      return null;
    request.event.permission = { requestId: permissionRequestId };
  }
  if (question !== undefined) {
    if (Object(question) !== question)
      return null;
    const { kind, id: questionId } = question;
    if (kind !== "form" && kind !== "page")
      return null;
    if (String(questionId) !== questionId || questionId.length === 0)
      return null;
    request.event.question = { kind, id: questionId };
  }
  if (content !== undefined) {
    if (Object(content) !== content || content.type !== type)
      return null;
    request.content = content;
  }
  return request;
};
// node_modules/@openchamber/sdk/dist/service-host.js
var SERVICE_HOST_PATH = "/service/call";
var OPENCHAMBER_HOST_CALLBACK_URL_ENV = "OPENCHAMBER_HOST_CALLBACK_URL";
var SERVICE_HOST_TIMEOUT_MS = 30000;
var SERVICE_SCHEDULE_IDLE_MS = 10 * 60000;
var MENTIONS_IDLE_MS = 10 * 60000;
class ServiceHostError extends Error {
  code;
  status;
  constructor(message, code, status) {
    super(message);
    this.name = "ServiceHostError";
    this.code = code;
    this.status = status;
  }
}
var createServiceHost = ({ env }) => {
  const call = async (method, input) => {
    const base = env[OPENCHAMBER_HOST_CALLBACK_URL_ENV];
    const token = env.OPENCHAMBER_SERVICE_TOKEN;
    if (!base || !token)
      throw new ServiceHostError("This service was not started by OpenChamber.", "HOST_UNAVAILABLE", 0);
    let response;
    try {
      response = await fetch(`${base.replace(/\/+$/, "")}${SERVICE_HOST_PATH}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ method, input }),
        signal: AbortSignal.timeout(SERVICE_HOST_TIMEOUT_MS)
      });
    } catch {
      throw new ServiceHostError("OpenChamber did not answer.", "HOST_UNAVAILABLE", 0);
    }
    const body = await response.json().catch(() => null);
    if (response.ok && body?.result !== undefined)
      return body.result;
    throw new ServiceHostError(body?.error?.message ?? `OpenChamber answered HTTP ${response.status}.`, body?.error?.code ?? "HOST_UNAVAILABLE", response.status);
  };
  return {
    sessions: {
      start: (input) => call("sessions.start", input),
      send: (sessionId, prompt) => call("sessions.send", { sessionId, prompt }),
      retry: (sessionId) => call("sessions.retry", { sessionId }),
      status: (sessionId) => call("sessions.status", { sessionId }),
      lastReply: (sessionId) => call("sessions.lastReply", { sessionId }),
      stop: (sessionId) => call("sessions.stop", { sessionId }),
      answerPermission: (sessionId, requestId, answer) => call("sessions.answerPermission", { sessionId, requestId, ...answer }),
      answerForm: (sessionId, formId, values, message) => call("sessions.answerForm", { sessionId, formId, values, ...message === undefined ? {} : { message } })
    },
    setInstructions: (directory, text) => call("instructions.set", { directory, text }),
    emit: (topic, data) => call("panels.emit", { topic, data }),
    readSettings: () => call("settings.read", {}).then(({ settings }) => settings),
    readLocale: () => call("locale.read", {}).then(({ locale }) => locale),
    opencodePlugin: {
      getOptions: () => call("opencodePlugin.getOptions", {}),
      setOptions: (options, update) => {
        const input = { options };
        if (update?.unset !== undefined)
          input.unset = update.unset;
        if (update?.replace !== undefined)
          input.replace = update.replace;
        return call("opencodePlugin.setOptions", input);
      }
    },
    needsConfiguration: (message) => call("status.set", { needsConfiguration: message }),
    setMark: (target, mark) => call("marks.set", { target, mark }),
    notify: (input) => call("notifications.send", input),
    providerAccounts: {
      list: () => call("providerAccounts.list", {}).then(({ providers }) => providers),
      activate: (input) => call("providerAccounts.activate", input)
    }
  };
};
// node_modules/@openchamber/sdk/dist/file-editor.js
var patternExpressions = new Map;
// node_modules/@openchamber/sdk/dist/opencode-plugin.js
var RESERVED_OPTION_KEYS = new Set(["prototype", "constructor"]);
// node_modules/@openchamber/sdk/dist/contract.js
var GUEST_FILE_STAT_KINDS = ["file", "directory", "other", "missing"];
var GUEST_GENERATE_LATE_KEEP_MS = 60 * 60000;
var HOST_REQUEST_ERROR_CODES = [
  "HOST_UNAVAILABLE",
  "HOST_TIMEOUT",
  "HOST_REJECTED",
  "DISCONNECTED",
  "DISABLED",
  "BAD_PATH",
  "NO_INTEGRATION",
  "NO_SERVICE",
  "SERVICE_FAILED",
  "REQUEST_FAILED",
  "RESPONSE_TOO_LARGE",
  "NO_SESSION",
  "SESSION_BUSY",
  "NOT_GRANTED",
  "NO_DIRECTORY",
  "NOT_FOUND",
  "FILE_TOO_LARGE",
  "DENIED",
  "NO_MODEL",
  "MODEL_FAILED",
  "TOO_MANY_NOTIFICATIONS",
  "UNSUPPORTED"
];
var SERVICE_STATUS_VALUES = ["stopped", "starting", "ready", "failed"];
var hostRequestErrorCodeSet = new Set(HOST_REQUEST_ERROR_CODES);
var serviceStatusSet = new Set(SERVICE_STATUS_VALUES);
var fileStatKindSet = new Set(GUEST_FILE_STAT_KINDS);
var HOST_PUSH_TYPES = new Set([
  "workspace",
  "shells",
  "knowledge",
  "workflow-runs",
  "ready",
  "directory",
  "session",
  "connection",
  "settings",
  "opencode-plugin-options",
  "session-lifecycle",
  "item",
  "resolve",
  "action",
  "service-event",
  "status-control-event",
  "popover-closed",
  "file-open",
  "file-snapshot",
  "file-saved",
  "generate-late",
  "microphone-audio",
  "microphone-ended"
]);
// node_modules/@openchamber/sdk/dist/service-providers.js
var BROWSER_CONTROL_ACTIONS = [
  "browser.open",
  "browser.snapshot",
  "browser.click",
  "browser.type",
  "browser.select",
  "browser.scroll",
  "browser.back",
  "browser.forward",
  "browser.inspect",
  "browser.capture",
  "browser.resize",
  "browser.close"
];
var BROWSER_PROVIDER_IDLE_MS = 10 * 60000;
var CONTROL_ACTIONS = new Set(BROWSER_CONTROL_ACTIONS);
var SOURCE_CONTROL_PROVIDER_IDLE_MS = 10 * 60000;
var NOTIFICATIONS_PROVIDER_IDLE_MS = 10 * 60000;
var TRACKER_PROVIDER_IDLE_MS = 10 * 60000;
var QUOTA_PROVIDER_IDLE_MS = 10 * 60000;
// node_modules/@openchamber/sdk/dist/service-surface.js
var SURFACE_CONTROLLERS = ["none", "agent", "user"];
var CONTROLLERS = new Set(SURFACE_CONTROLLERS);
// src/service/app.ts
import { randomUUID } from "node:crypto";

// src/shared/domain.ts
var SCHEMA_VERSION = 1;
var COLUMNS = ["draft", "ready", "in-progress", "review", "done"];
var REVIEW_REASONS = ["needs-input", "finished", "failed"];
var CHATS_SCOPE_ID = "openchamber:chats";
var CHATS_SCOPE_LABEL = "Chats";
var CHATS_SCOPE = { id: CHATS_SCOPE_ID, label: CHATS_SCOPE_LABEL };
var TITLE_MAX = 200;
var PROMPT_MAX = 64000;
var AGENT_MAX = 80;
var VARIANT_MAX = 64;
var PROJECT_ID_MAX = 256;
var PROJECT_LABEL_MAX = 200;
var MODEL_PROVIDER_MAX = 128;
var MODEL_ID_MAX = 256;
var SESSION_ID_MAX = 256;
var DIRECTORY_MAX = 4096;
var START_ERROR_MAX = 2000;
var INTERRUPTED_START_MESSAGE = "OpenChamber stopped while this start was in progress. Check your sessions for one that may have been created, then retry or return the card to Ready.";

class KanbanError extends Error {
  code;
  status;
  constructor(code, message, status = 409) {
    super(message);
    this.name = "KanbanError";
    this.code = code;
    this.status = status;
  }
}

class StateFileError extends Error {
  constructor(message) {
    super(message);
    this.name = "StateFileError";
  }
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value, key);
}
function assertAllowedKeys(input, allowed, label) {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) {
      throw new KanbanError("VALIDATION", `Unknown field "${key}" on ${label}.`, 400);
    }
  }
}
function emptyState() {
  return { schemaVersion: SCHEMA_VERSION, lastUsedProject: null, cards: [] };
}
function cleanText(value, name, max) {
  if (typeof value !== "string")
    throw new KanbanError("VALIDATION", `${name} must be text.`, 400);
  const text = value.trim();
  if (!text)
    throw new KanbanError("VALIDATION", `${name} is required.`, 400);
  if (text.length > max)
    throw new KanbanError("VALIDATION", `${name} must be at most ${max} characters.`, 400);
  return text;
}
function cleanTitle(value) {
  if (typeof value !== "string")
    throw new KanbanError("VALIDATION", "Title must be text.", 400);
  const title = value.trim();
  if (title.length > TITLE_MAX) {
    throw new KanbanError("VALIDATION", `Title must be at most ${TITLE_MAX} characters.`, 400);
  }
  return title;
}
function cleanPrompt(value) {
  if (typeof value !== "string")
    throw new KanbanError("VALIDATION", "Prompt must be text.", 400);
  if (value.length > PROMPT_MAX) {
    throw new KanbanError("VALIDATION", `Prompt must be at most ${PROMPT_MAX.toLocaleString("en-US")} characters.`, 400);
  }
  return value;
}
function cleanAgent(value) {
  if (value === null || value === undefined)
    return null;
  if (typeof value !== "string")
    throw new KanbanError("VALIDATION", "Agent must be text.", 400);
  const agent = value.trim();
  if (agent.length > AGENT_MAX) {
    throw new KanbanError("VALIDATION", `Agent must be at most ${AGENT_MAX} characters.`, 400);
  }
  return agent.length > 0 ? agent : null;
}
function cleanVariant(value) {
  if (value === null || value === undefined)
    return null;
  if (typeof value !== "string")
    throw new KanbanError("VALIDATION", "Thinking level must be text.", 400);
  const variant = value.trim();
  if (variant.length > VARIANT_MAX) {
    throw new KanbanError("VALIDATION", `Thinking level must be at most ${VARIANT_MAX} characters.`, 400);
  }
  return variant.length > 0 ? variant : null;
}
function cleanModel(value) {
  if (value === null || value === undefined)
    return null;
  if (!isRecord(value))
    throw new KanbanError("VALIDATION", "Model must be a provider and model ID.", 400);
  return {
    providerID: cleanText(value.providerID, "Model provider ID", MODEL_PROVIDER_MAX),
    modelID: cleanText(value.modelID, "Model ID", MODEL_ID_MAX)
  };
}
function cleanProject(value) {
  if (!isRecord(value))
    throw new KanbanError("VALIDATION", "Choose a project for this card.", 400);
  const id = cleanText(value.id, "Project ID", PROJECT_ID_MAX);
  if (id === CHATS_SCOPE_ID)
    return { ...CHATS_SCOPE };
  const label = cleanText(value.label, "Project name", PROJECT_LABEL_MAX);
  return { id, label };
}
function readyProblems(input) {
  const problems = [];
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title)
    problems.push({ field: "title", message: "Add a title first." });
  else if (title.length > TITLE_MAX) {
    problems.push({ field: "title", message: `Title must be at most ${TITLE_MAX} characters.` });
  }
  const prompt = typeof input.prompt === "string" ? input.prompt : "";
  if (!prompt.trim())
    problems.push({ field: "prompt", message: "Add a prompt first." });
  else if (prompt.length > PROMPT_MAX) {
    problems.push({ field: "prompt", message: `Prompt must be at most ${PROMPT_MAX.toLocaleString("en-US")} characters.` });
  }
  try {
    cleanProject(input.project);
  } catch (error) {
    problems.push({ field: "project", message: error instanceof Error ? error.message : "Choose a project for this card." });
  }
  return problems;
}
function assertReadyRequirements(card) {
  const problem = readyProblems(card)[0];
  if (problem)
    throw new KanbanError("VALIDATION", problem.message, 400);
}
function readExpectedRevision(input) {
  const value = input.expectedRevision;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new KanbanError("VALIDATION", "expectedRevision must be the card's current revision number.", 400);
  }
  return value;
}
function requireCard(state, cardId) {
  const card = state.cards.find((entry) => entry.id === cardId);
  if (!card)
    throw new KanbanError("NOT_FOUND", "That card no longer exists.", 404);
  return card;
}
function assertRevision(card, expectedRevision) {
  if (card.revision !== expectedRevision) {
    throw new KanbanError("REVISION_CONFLICT", "This card changed since you last loaded it. The board was refreshed; review it and try again.", 409);
  }
}
function touch(card, now) {
  card.revision += 1;
  card.updatedAt = now;
}
function createCard(state, input, ctx) {
  if (!isRecord(input))
    throw new KanbanError("VALIDATION", "Card data must be a JSON object.", 400);
  assertAllowedKeys(input, ["title", "prompt", "project", "model", "variant", "agent"], "card");
  const title = input.title === undefined ? "" : cleanTitle(input.title);
  const prompt = input.prompt === undefined ? "" : cleanPrompt(input.prompt);
  const project = input.project === undefined ? cleanProject(state.lastUsedProject ?? CHATS_SCOPE) : cleanProject(input.project);
  const model = cleanModel(input.model);
  const variant = cleanVariant(input.variant);
  const agent = cleanAgent(input.agent);
  const card = {
    id: ctx.id,
    title,
    prompt,
    column: "draft",
    project,
    model,
    variant,
    agent,
    linkedSessionId: null,
    linkedDirectory: null,
    linkedAt: null,
    reviewReason: null,
    startAttempt: null,
    createdAt: ctx.now,
    updatedAt: ctx.now,
    startedAt: null,
    doneAt: null,
    revision: 1
  };
  state.cards.unshift(card);
  state.lastUsedProject = { ...project };
  return card;
}
function applyCardPatch(state, cardId, patch, expectedRevision, now) {
  const card = requireCard(state, cardId);
  const keys = Object.keys(patch);
  if (keys.length === 0)
    throw new KanbanError("VALIDATION", "Nothing to update.", 400);
  assertRevision(card, expectedRevision);
  if (card.column === "done") {
    throw new KanbanError("CARD_LOCKED", "Done cards are read-only. Delete the card if you no longer need it.", 409);
  }
  let changed = false;
  if (hasOwn(patch, "title")) {
    const title = cleanTitle(patch.title);
    if (!title && card.column !== "draft") {
      throw new KanbanError("VALIDATION", "Title cannot be empty once a card leaves Draft.", 400);
    }
    if (title !== card.title) {
      card.title = title;
      changed = true;
    }
  }
  if (hasOwn(patch, "prompt")) {
    if (card.column !== "draft") {
      throw new KanbanError("CARD_LOCKED", "The prompt is locked. Move the card back to Draft to edit it.", 409);
    }
    const prompt = cleanPrompt(patch.prompt);
    if (prompt !== card.prompt) {
      card.prompt = prompt;
      changed = true;
    }
  }
  if (hasOwn(patch, "project")) {
    if (card.column !== "draft" && card.column !== "ready") {
      throw new KanbanError("CARD_LOCKED", "The project is locked once work starts.", 409);
    }
    const project = cleanProject(patch.project);
    if (project.id !== card.project.id || project.label !== card.project.label) {
      card.project = project;
      changed = true;
    }
    if (state.lastUsedProject?.id !== project.id || state.lastUsedProject?.label !== project.label) {
      state.lastUsedProject = { ...project };
      changed = true;
    }
  }
  if (hasOwn(patch, "model")) {
    if (card.column !== "draft" && card.column !== "ready") {
      throw new KanbanError("CARD_LOCKED", "The model can only be changed in Draft or Ready.", 409);
    }
    const model = cleanModel(patch.model);
    if ((model?.providerID ?? null) !== (card.model?.providerID ?? null) || (model?.modelID ?? null) !== (card.model?.modelID ?? null)) {
      card.model = model;
      changed = true;
    }
  }
  if (hasOwn(patch, "agent")) {
    if (card.column !== "draft" && card.column !== "ready") {
      throw new KanbanError("CARD_LOCKED", "The agent can only be changed in Draft or Ready.", 409);
    }
    const agent = cleanAgent(patch.agent);
    if (agent !== card.agent) {
      card.agent = agent;
      changed = true;
    }
  }
  if (hasOwn(patch, "variant")) {
    if (card.column !== "draft" && card.column !== "ready") {
      throw new KanbanError("CARD_LOCKED", "The thinking level can only be changed in Draft or Ready.", 409);
    }
    const variant = cleanVariant(patch.variant);
    if (variant !== card.variant) {
      card.variant = variant;
      changed = true;
    }
  }
  if (changed)
    touch(card, now);
  return { card, changed };
}
function patchFromBody(input) {
  assertAllowedKeys(input, ["expectedRevision", "title", "prompt", "project", "model", "variant", "agent"], "card update");
  const expectedRevision = readExpectedRevision(input);
  const patch = {};
  for (const key of ["title", "prompt", "project", "model", "variant", "agent"]) {
    if (hasOwn(input, key))
      patch[key] = input[key];
  }
  if (Object.keys(patch).length === 0)
    throw new KanbanError("VALIDATION", "Nothing to update.", 400);
  return { patch, expectedRevision };
}
function applyTransition(state, cardId, to, expectedRevision, now) {
  const card = requireCard(state, cardId);
  if (to !== "ready" && to !== "draft" && to !== "done") {
    throw new KanbanError("INVALID_TRANSITION", "That move is not available. Manual moves are Draft → Ready, Ready → Draft, and Review → Done.", 409);
  }
  if (to === "ready") {
    if (card.column !== "draft")
      throw new KanbanError("INVALID_TRANSITION", "Only Draft cards can move to Ready.", 409);
    assertRevision(card, expectedRevision);
    assertReadyRequirements(card);
    card.column = "ready";
    card.reviewReason = null;
    card.doneAt = null;
    touch(card, now);
    return { card, changed: true };
  }
  if (to === "draft") {
    if (card.column !== "ready")
      throw new KanbanError("INVALID_TRANSITION", "Only Ready cards can move back to Draft.", 409);
    if (card.linkedSessionId || card.startAttempt) {
      throw new KanbanError("CARD_LOCKED", "This card has a linked session or start attempt, so it cannot move back to Draft.", 409);
    }
    assertRevision(card, expectedRevision);
    card.column = "draft";
    card.reviewReason = null;
    touch(card, now);
    return { card, changed: true };
  }
  if (card.column !== "review")
    throw new KanbanError("INVALID_TRANSITION", "Only Review cards can move to Done.", 409);
  assertRevision(card, expectedRevision);
  card.column = "done";
  card.reviewReason = null;
  card.doneAt = now;
  touch(card, now);
  return { card, changed: true };
}
function snapshotStartPayload(card, attemptId) {
  return {
    cardId: card.id,
    attemptId,
    title: card.title,
    prompt: card.prompt,
    project: { ...card.project },
    model: card.model ? { ...card.model } : null,
    variant: card.variant,
    agent: card.agent
  };
}
function hostStartInput(payload) {
  const input = {
    projectId: payload.project.id,
    title: payload.title,
    prompt: payload.prompt
  };
  if (payload.model)
    input.model = `${payload.model.providerID}/${payload.model.modelID}`;
  if (payload.variant)
    input.variant = payload.variant;
  if (payload.agent)
    input.agent = payload.agent;
  return input;
}
function beginStart(state, cardId, expectedRevision, now, attemptId) {
  const card = requireCard(state, cardId);
  if (card.startAttempt?.state === "starting") {
    throw new KanbanError("START_IN_FLIGHT", "A start is already in progress for this card.", 409);
  }
  if (card.linkedSessionId) {
    throw new KanbanError("ALREADY_STARTED", "This card is already linked to a session.", 409);
  }
  if (card.column === "in-progress" && card.startAttempt) {
    throw new KanbanError("INVALID_TRANSITION", "This card's start failed. Use Retry start or Return to Ready.", 409);
  }
  if (card.column !== "ready") {
    throw new KanbanError("INVALID_TRANSITION", "Only Ready cards can start work.", 409);
  }
  if (card.startAttempt) {
    throw new KanbanError("START_IN_FLIGHT", "A start is already in progress for this card.", 409);
  }
  assertRevision(card, expectedRevision);
  assertReadyRequirements(card);
  card.column = "in-progress";
  card.reviewReason = null;
  card.doneAt = null;
  card.startedAt = now;
  card.startAttempt = { id: attemptId, state: "starting", startedAt: now };
  touch(card, now);
  return { card, start: snapshotStartPayload(card, attemptId) };
}
function beginRetryStart(state, cardId, expectedRevision, now, attemptId) {
  const card = requireCard(state, cardId);
  if (card.startAttempt?.state === "starting") {
    throw new KanbanError("START_IN_FLIGHT", "A start is already in progress for this card.", 409);
  }
  if (card.linkedSessionId) {
    throw new KanbanError("ALREADY_STARTED", "This card is already linked to a session.", 409);
  }
  if (card.column !== "in-progress" || !card.startAttempt) {
    throw new KanbanError("INVALID_TRANSITION", "Only an In Progress card with a failed or interrupted start can retry.", 409);
  }
  assertRevision(card, expectedRevision);
  assertReadyRequirements(card);
  card.startedAt = now;
  card.startAttempt = { id: attemptId, state: "starting", startedAt: now };
  touch(card, now);
  return { card, start: snapshotStartPayload(card, attemptId) };
}
function finishStartSuccess(state, cardId, attemptId, session, now) {
  const card = state.cards.find((entry) => entry.id === cardId) ?? null;
  if (!card)
    return { changed: false, card: null };
  if (card.startAttempt?.id !== attemptId || card.startAttempt.state !== "starting") {
    return { changed: false, card };
  }
  card.linkedSessionId = session.sessionId;
  card.linkedDirectory = session.directory;
  card.linkedAt = now;
  card.startAttempt = null;
  card.startedAt = card.startedAt ?? now;
  touch(card, now);
  return { changed: true, card };
}
function finishStartFailure(state, cardId, attemptId, message, now) {
  const card = state.cards.find((entry) => entry.id === cardId) ?? null;
  if (!card)
    return { changed: false, card: null };
  if (card.startAttempt?.id !== attemptId || card.startAttempt.state !== "starting") {
    return { changed: false, card };
  }
  const error = (message.trim() || "OpenChamber could not start the session.").slice(0, START_ERROR_MAX);
  card.startAttempt = {
    id: attemptId,
    state: "failed",
    startedAt: card.startAttempt.startedAt,
    endedAt: now,
    error
  };
  touch(card, now);
  return { changed: true, card };
}
function returnToReady(state, cardId, expectedRevision, now) {
  const card = requireCard(state, cardId);
  if (card.linkedSessionId) {
    throw new KanbanError("ALREADY_STARTED", "This card already has a linked session, so it can't return to Ready.", 409);
  }
  if (card.startAttempt?.state === "starting") {
    throw new KanbanError("START_IN_FLIGHT", "The start is still in progress.", 409);
  }
  if (card.column !== "in-progress" || !card.startAttempt) {
    throw new KanbanError("INVALID_TRANSITION", card.column === "ready" ? "This card is already Ready." : "Only an In Progress card with a failed or interrupted start can return to Ready.", 409);
  }
  assertRevision(card, expectedRevision);
  card.column = "ready";
  card.startAttempt = null;
  card.startedAt = null;
  card.reviewReason = null;
  card.doneAt = null;
  touch(card, now);
  return { card, changed: true };
}
function recoverInterruptedStarts(state, now) {
  const changedIds = [];
  for (const card of state.cards) {
    if (card.startAttempt?.state !== "starting")
      continue;
    card.startAttempt = {
      id: card.startAttempt.id,
      state: "interrupted",
      startedAt: card.startAttempt.startedAt,
      endedAt: now,
      error: INTERRUPTED_START_MESSAGE
    };
    touch(card, now);
    changedIds.push(card.id);
  }
  return changedIds;
}
function deleteCard(state, cardId, expectedRevision) {
  const index = state.cards.findIndex((entry) => entry.id === cardId);
  if (index < 0)
    throw new KanbanError("NOT_FOUND", "That card no longer exists.", 404);
  const card = state.cards[index];
  if (expectedRevision !== undefined)
    assertRevision(card, expectedRevision);
  state.cards.splice(index, 1);
  return { card, changed: true };
}
function applySessionEvent(state, event, now) {
  const changedIds = [];
  for (const card of state.cards) {
    if (card.linkedSessionId !== event.sessionId)
      continue;
    if (card.column !== "in-progress" && card.column !== "review")
      continue;
    let nextColumn = null;
    let nextReason = null;
    switch (event.type) {
      case "question-asked":
      case "permission-asked":
        nextColumn = "review";
        nextReason = "needs-input";
        break;
      case "turn-finished":
        nextColumn = "review";
        nextReason = "finished";
        break;
      case "turn-failed":
        nextColumn = "review";
        nextReason = "failed";
        break;
      case "turn-started":
        if (card.column === "review") {
          nextColumn = "in-progress";
          nextReason = null;
        }
        break;
      default:
        break;
    }
    if (!nextColumn)
      continue;
    if (card.column === nextColumn && card.reviewReason === nextReason)
      continue;
    card.column = nextColumn;
    card.reviewReason = nextReason;
    touch(card, now);
    changedIds.push(card.id);
  }
  return { changed: changedIds.length > 0, cardIds: changedIds };
}
function computeDesiredMarkSessions(cards) {
  const sessions = new Set;
  for (const card of cards) {
    if (card.column === "review" && card.reviewReason === "needs-input" && card.linkedSessionId) {
      sessions.add(card.linkedSessionId);
    }
  }
  return [...sessions];
}
function reconcileTarget(card, status) {
  if (!card.linkedSessionId)
    return null;
  if (card.column !== "in-progress" && card.column !== "review")
    return null;
  if (status === "waiting")
    return { column: "review", reviewReason: "needs-input" };
  if (status === "busy") {
    return card.column === "review" ? { column: "in-progress", reviewReason: null } : null;
  }
  if (card.column === "in-progress")
    return { column: "review", reviewReason: "finished" };
  if (card.reviewReason === "needs-input")
    return { column: "review", reviewReason: "finished" };
  return null;
}
function applyReconcileResults(state, results, now) {
  const changedIds = [];
  for (const result of results) {
    const card = state.cards.find((entry) => entry.id === result.cardId);
    if (!card || card.linkedSessionId !== result.sessionId)
      continue;
    const target = reconcileTarget(card, result.status);
    if (!target)
      continue;
    if (card.column === target.column && card.reviewReason === target.reviewReason)
      continue;
    card.column = target.column;
    card.reviewReason = target.reviewReason;
    touch(card, now);
    changedIds.push(card.id);
  }
  return { changed: changedIds.length > 0, cardIds: changedIds };
}
function fail(message) {
  throw new StateFileError(message);
}
function storedTimestamp(value, name) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0)
    fail(`${name} must be a timestamp.`);
  return value;
}
function storedNullableTimestamp(value, name) {
  if (value === null || value === undefined)
    return null;
  return storedTimestamp(value, name);
}
function storedProject(value, name) {
  if (!isRecord(value))
    fail(`${name} must be a project scope.`);
  try {
    return cleanProject(value);
  } catch (error) {
    fail(`${name}: ${error instanceof Error ? error.message : "invalid project scope."}`);
  }
}
function storedModel(value, name) {
  if (value === null || value === undefined)
    return null;
  if (!isRecord(value))
    fail(`${name} must be a provider and model ID.`);
  const providerID = value.providerID;
  const modelID = value.modelID;
  if (typeof providerID !== "string" || !providerID.trim() || providerID.length > MODEL_PROVIDER_MAX) {
    fail(`${name}.providerID is invalid.`);
  }
  if (typeof modelID !== "string" || !modelID.trim() || modelID.length > MODEL_ID_MAX) {
    fail(`${name}.modelID is invalid.`);
  }
  return { providerID: providerID.trim(), modelID: modelID.trim() };
}
function storedAgent(value, name) {
  if (value === null || value === undefined)
    return null;
  if (typeof value !== "string")
    fail(`${name} must be text or null.`);
  const agent = value.trim();
  if (agent.length > AGENT_MAX)
    fail(`${name} is longer than ${AGENT_MAX} characters.`);
  return agent.length > 0 ? agent : null;
}
function storedVariant(value, name) {
  if (value === null || value === undefined)
    return null;
  if (typeof value !== "string")
    fail(`${name} must be text or null.`);
  const variant = value.trim();
  if (variant.length > VARIANT_MAX)
    fail(`${name} is longer than ${VARIANT_MAX} characters.`);
  return variant.length > 0 ? variant : null;
}
function storedStartAttempt(value, name) {
  if (value === null || value === undefined)
    return null;
  if (!isRecord(value))
    fail(`${name} must be an object or null.`);
  const id = value.id;
  if (typeof id !== "string" || !id.trim() || id.length > 256)
    fail(`${name}.id is invalid.`);
  const state = value.state;
  if (state !== "starting" && state !== "failed" && state !== "interrupted") {
    fail(`${name}.state is invalid.`);
  }
  const startedAt = storedTimestamp(value.startedAt, `${name}.startedAt`);
  if (state === "starting") {
    if (value.error !== undefined || value.endedAt !== undefined) {
      fail(`${name} is starting but already has a result.`);
    }
    return { id, state, startedAt };
  }
  const endedAt = storedTimestamp(value.endedAt, `${name}.endedAt`);
  const error = value.error;
  if (typeof error !== "string" || !error.trim() || error.length > START_ERROR_MAX) {
    fail(`${name}.error must be a short message.`);
  }
  return { id, state, startedAt, endedAt, error };
}
function storedCard(value, index) {
  const where = `cards[${index}]`;
  if (!isRecord(value))
    fail(`${where} must be an object.`);
  const id = value.id;
  if (typeof id !== "string" || !id.trim() || id.length > 256)
    fail(`${where}.id is invalid.`);
  const column = value.column;
  if (typeof column !== "string" || !COLUMNS.includes(column)) {
    fail(`${where}.column is invalid.`);
  }
  const cardColumn = column;
  const rawTitle = value.title;
  if (typeof rawTitle !== "string")
    fail(`${where}.title must be text.`);
  if (rawTitle.length > TITLE_MAX)
    fail(`${where}.title is too long.`);
  const title = rawTitle.trim();
  if (cardColumn !== "draft" && !title)
    fail(`${where}.title cannot be empty outside Draft.`);
  const rawPrompt = value.prompt;
  if (typeof rawPrompt !== "string")
    fail(`${where}.prompt must be text.`);
  if (rawPrompt.length > PROMPT_MAX)
    fail(`${where}.prompt is too long.`);
  if (cardColumn !== "draft" && !rawPrompt.trim())
    fail(`${where}.prompt cannot be empty outside Draft.`);
  const project = storedProject(value.project, `${where}.project`);
  const model = storedModel(value.model, `${where}.model`);
  const variant = storedVariant(value.variant, `${where}.variant`);
  const agent = storedAgent(value.agent, `${where}.agent`);
  const linkedSessionId = value.linkedSessionId ?? null;
  if (linkedSessionId !== null) {
    if (typeof linkedSessionId !== "string" || !linkedSessionId.trim() || linkedSessionId.length > SESSION_ID_MAX) {
      fail(`${where}.linkedSessionId is invalid.`);
    }
  }
  const linkedDirectory = value.linkedDirectory ?? null;
  if (linkedDirectory !== null) {
    if (typeof linkedDirectory !== "string" || linkedDirectory.length > DIRECTORY_MAX) {
      fail(`${where}.linkedDirectory is invalid.`);
    }
  }
  const linkedAt = storedNullableTimestamp(value.linkedAt, `${where}.linkedAt`);
  const reviewReason = value.reviewReason ?? null;
  if (reviewReason !== null && !REVIEW_REASONS.includes(reviewReason)) {
    fail(`${where}.reviewReason is invalid.`);
  }
  const startAttempt = storedStartAttempt(value.startAttempt, `${where}.startAttempt`);
  const createdAt = storedTimestamp(value.createdAt, `${where}.createdAt`);
  const updatedAt = storedTimestamp(value.updatedAt, `${where}.updatedAt`);
  const startedAt = storedNullableTimestamp(value.startedAt, `${where}.startedAt`);
  const doneAt = storedNullableTimestamp(value.doneAt, `${where}.doneAt`);
  const revision = value.revision;
  if (typeof revision !== "number" || !Number.isInteger(revision) || revision < 1) {
    fail(`${where}.revision must be a positive integer.`);
  }
  if (cardColumn === "draft" || cardColumn === "ready") {
    if (linkedSessionId !== null || linkedDirectory !== null || linkedAt !== null) {
      fail(`${where} is ${cardColumn} but has a linked session.`);
    }
    if (reviewReason !== null || startAttempt !== null || startedAt !== null || doneAt !== null) {
      fail(`${where} has fields that do not belong in ${cardColumn}.`);
    }
  } else if (cardColumn === "in-progress") {
    if (reviewReason !== null || doneAt !== null || startedAt === null) {
      fail(`${where} is in-progress but is missing its start details.`);
    }
    const linked = linkedSessionId !== null;
    const attempting = startAttempt !== null;
    if (linked === attempting) {
      fail(`${where} must have exactly one linked session or start attempt.`);
    }
    if (linked) {
      if (linkedAt === null)
        fail(`${where} is linked but has no linkedAt timestamp.`);
    } else if (linkedDirectory !== null || linkedAt !== null) {
      fail(`${where} has a start attempt but also linked session fields.`);
    }
  } else if (cardColumn === "review") {
    if (linkedSessionId === null || linkedAt === null || reviewReason === null || startAttempt !== null || doneAt !== null || startedAt === null) {
      fail(`${where} is in Review but its review fields are incomplete.`);
    }
  } else if (cardColumn === "done") {
    if (linkedSessionId === null || linkedAt === null || startedAt === null || doneAt === null) {
      fail(`${where} is Done but its completion fields are incomplete.`);
    }
    if (reviewReason !== null || startAttempt !== null) {
      fail(`${where} is Done but still has active review or start fields.`);
    }
  }
  return {
    id,
    title,
    prompt: rawPrompt,
    column: cardColumn,
    project,
    model,
    variant,
    agent,
    linkedSessionId,
    linkedDirectory,
    linkedAt,
    reviewReason,
    startAttempt,
    createdAt,
    updatedAt,
    startedAt,
    doneAt,
    revision
  };
}
function parseStoredState(value) {
  if (!isRecord(value))
    fail("The state file does not contain a JSON object.");
  if (value.schemaVersion !== SCHEMA_VERSION) {
    fail(`Unsupported state file version: ${String(value.schemaVersion)}. This extension understands version ${SCHEMA_VERSION}.`);
  }
  const lastUsedProject = value.lastUsedProject === null || value.lastUsedProject === undefined ? null : storedProject(value.lastUsedProject, "lastUsedProject");
  if (!Array.isArray(value.cards))
    fail("cards must be an array.");
  const cards = [];
  const ids = new Set;
  for (let index = 0;index < value.cards.length; index += 1) {
    const card = storedCard(value.cards[index], index);
    if (ids.has(card.id))
      fail(`Duplicate card id: ${card.id}.`);
    ids.add(card.id);
    cards.push(card);
  }
  return { schemaVersion: SCHEMA_VERSION, lastUsedProject, cards };
}

// src/service/agents.ts
import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
var BUILT_IN_AGENTS = ["build", "plan"];
var FALLBACK_AGENTS = ["ask", "build", "plan"];
function openCodeConfigDir() {
  return join(homedir(), ".config", "opencode");
}
function defaultAgentDirs() {
  const config = openCodeConfigDir();
  return [join(config, "agents"), join(config, "agent")];
}
function defaultOpenCodeConfigPath() {
  return join(openCodeConfigDir(), "opencode.json");
}
function isSelectableAgentMarkdown(content) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/.exec(content);
  if (!match)
    return true;
  const frontmatter = match[1] ?? "";
  if (/^\s*mode:\s*['"]?subagent['"]?\s*$/mi.test(frontmatter))
    return false;
  if (/^\s*(hidden|disable|disabled):\s*true\s*$/mi.test(frontmatter))
    return false;
  return true;
}
function parseInlineAgentNames(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return [];
  const record = parsed;
  const names = [];
  for (const key of ["agent", "agents"]) {
    const section = record[key];
    if (!section || typeof section !== "object" || Array.isArray(section))
      continue;
    for (const [name, config] of Object.entries(section)) {
      const trimmed = name.trim();
      if (!trimmed)
        continue;
      if (config && typeof config === "object" && !Array.isArray(config)) {
        const entry = config;
        const mode = typeof entry.mode === "string" ? entry.mode.trim().toLowerCase() : "";
        if (mode === "subagent")
          continue;
        if (entry.hidden === true || entry.disable === true || entry.disabled === true)
          continue;
      }
      names.push(trimmed);
    }
  }
  return names;
}
async function readOpenChamberAgents(dirs = defaultAgentDirs(), configPath = defaultOpenCodeConfigPath()) {
  const names = new Set(BUILT_IN_AGENTS);
  let readAnyDir = false;
  for (const dir of dirs) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    readAnyDir = true;
    for (const entry of entries) {
      if (!entry.isFile())
        continue;
      const lower = entry.name.toLowerCase();
      if (!lower.endsWith(".md"))
        continue;
      const name = entry.name.slice(0, -3).trim();
      if (!name)
        continue;
      try {
        const content = await readFile(join(dir, entry.name), "utf8");
        if (!isSelectableAgentMarkdown(content))
          continue;
      } catch {
        continue;
      }
      names.add(name);
    }
  }
  try {
    const text = await readFile(configPath, "utf8");
    for (const name of parseInlineAgentNames(text))
      names.add(name);
  } catch {}
  if (!readAnyDir && names.size === BUILT_IN_AGENTS.length) {
    return [...FALLBACK_AGENTS];
  }
  return [...names].sort((left, right) => left.localeCompare(right));
}

// src/service/defaults.ts
import { readFile as readFile2 } from "node:fs/promises";
import { homedir as homedir2 } from "node:os";
import { join as join2, resolve } from "node:path";
var EMPTY_DEFAULTS = { model: null, variant: null, agent: null };
function cleanDefault(value) {
  if (typeof value !== "string")
    return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}
function parseOpenChamberSettings(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ...EMPTY_DEFAULTS };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return { ...EMPTY_DEFAULTS };
  const record = parsed;
  return {
    model: cleanDefault(record.defaultModel),
    variant: cleanDefault(record.defaultVariant),
    agent: cleanDefault(record.defaultAgent)
  };
}
function parseOpenChamberDesktopPort(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return null;
  const port = parsed.desktopLocalPort;
  return typeof port === "number" && Number.isInteger(port) && port > 0 && port <= 65535 ? port : null;
}
function openChamberDataDir(env = process.env) {
  const configured = env.OPENCHAMBER_DATA_DIR?.trim();
  return configured ? resolve(configured) : join2(homedir2(), ".config", "openchamber");
}
function openChamberSettingsPath(env = process.env) {
  return join2(openChamberDataDir(env), "settings.json");
}
async function readOpenChamberDefaults(settingsPath = openChamberSettingsPath()) {
  try {
    return parseOpenChamberSettings(await readFile2(settingsPath, "utf8"));
  } catch {
    return { ...EMPTY_DEFAULTS };
  }
}
async function readOpenChamberLocalPort(settingsPath = openChamberSettingsPath()) {
  try {
    return parseOpenChamberDesktopPort(await readFile2(settingsPath, "utf8"));
  } catch {
    return null;
  }
}

// src/service/work.ts
function sessionWorkDoneBody(doneAt) {
  return {
    patch: {
      openchamber: {
        work: {
          state: "done",
          doneAt,
          suggestDoneAt: null
        }
      }
    }
  };
}
function createOpenChamberWorkMarker(options = {}) {
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  return async ({ sessionId, directory, doneAt }) => {
    const port = await readOpenChamberLocalPort(options.settingsPath ?? openChamberSettingsPath());
    if (port === null) {
      throw new Error("OpenChamber desktop port is not available in settings.json.");
    }
    const body = sessionWorkDoneBody(doneAt);
    if (directory)
      body.directory = directory;
    const url = `http://127.0.0.1:${port}/api/openchamber/sessions/${encodeURIComponent(sessionId)}/metadata`;
    let response;
    try {
      response = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (error) {
      throw new Error(`OpenChamber's local API is unreachable: ${error instanceof Error ? error.message : String(error)}`);
    }
    if (!response.ok) {
      const detail = (await response.text().catch(() => "")).trim().slice(0, 200);
      throw new Error(`OpenChamber answered HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
    }
    await response.text().catch(() => "");
  };
}

// src/service/app.ts
var STATE_CHANGED_TOPIC = "state-changed";
var NEEDS_INPUT_MARK = {
  icon: "question-line",
  tone: "warning",
  text: "Needs input"
};
function describeError(error) {
  if (error instanceof Error && error.message.trim())
    return error.message.trim();
  if (typeof error === "string" && error.trim())
    return error.trim();
  return "OpenChamber could not start the session.";
}
function logError(error) {
  if (error instanceof Error && error.message.trim())
    return error.message.trim();
  return String(error);
}
function requireRecord(input, label) {
  if (!isRecord(input))
    throw new KanbanError("VALIDATION", `${label} must be a JSON object.`, 400);
  return input;
}
function assertKeys(input, allowed, label) {
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key))
      throw new KanbanError("VALIDATION", `Unknown field "${key}" on ${label}.`, 400);
  }
}
async function mapWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;; ) {
      const index = next;
      next += 1;
      if (index >= items.length)
        return;
      results[index] = await worker(items[index], index);
    }
  });
  await Promise.all(runners);
  return results;
}

class KanbanService {
  store;
  host;
  now;
  newId;
  log;
  readDefaults;
  readAgents;
  markSessionWorkDone;
  markedSessions = new Set;
  workMarkedSessions = new Set;
  effects = new Set;
  effectChain = Promise.resolve();
  reconcileChain = Promise.resolve();
  background = new Set;
  constructor(options) {
    this.store = options.store;
    this.host = options.host;
    this.now = options.now ?? Date.now;
    this.newId = options.newId ?? randomUUID;
    this.log = options.log ?? ((message) => console.error(`[kanban-board] ${message}`));
    this.readDefaults = options.readDefaults ?? readOpenChamberDefaults;
    this.readAgents = options.readAgents ?? readOpenChamberAgents;
    this.markSessionWorkDone = options.markSessionWorkDone ?? createOpenChamberWorkMarker();
  }
  async init() {
    const loaded = await this.store.load(this.now());
    if (loaded.interruptedIds.length > 0) {
      this.log(`Marked ${loaded.interruptedIds.length} unfinished start attempt(s) as interrupted. They wait for the user.`);
    }
    if (loaded.storageError) {
      this.log(loaded.storageError);
    }
    return { interruptedIds: loaded.interruptedIds };
  }
  afterListen() {
    this.schedulePublish(true);
    this.reconcile().catch((error) => {
      this.log(`Startup reconciliation failed: ${logError(error)}`);
    });
  }
  getState() {
    return { state: this.store.getState(), storageError: this.store.storageError };
  }
  getDefaults() {
    return this.readDefaults();
  }
  getAgents() {
    return this.readAgents();
  }
  newAttemptId() {
    return `att_${this.newId()}`;
  }
  async mutate(fn) {
    const outcome = await this.store.mutate(fn);
    if (outcome.changed)
      this.schedulePublish();
    return outcome.value;
  }
  async createCard(input) {
    const card = await this.mutate((draft) => {
      const created = createCard(draft, input, { now: this.now(), id: `card_${this.newId()}` });
      return { changed: true, value: structuredClone(created) };
    });
    return { card };
  }
  async patchCard(cardId, input) {
    const body = requireRecord(input, "card update");
    const { patch, expectedRevision } = patchFromBody(body);
    const card = await this.mutate((draft) => {
      const result = applyCardPatch(draft, cardId, patch, expectedRevision, this.now());
      return { changed: result.changed, value: structuredClone(result.card) };
    });
    return { card };
  }
  async transition(cardId, input) {
    const body = requireRecord(input, "transition request");
    assertKeys(body, ["to", "expectedRevision"], "transition request");
    const expectedRevision = readExpectedRevision(body);
    const card = await this.mutate((draft) => {
      const result = applyTransition(draft, cardId, body.to, expectedRevision, this.now());
      return { changed: result.changed, value: structuredClone(result.card) };
    });
    if (card.column === "done") {
      this.enqueueEffect(() => this.markDoneSessionWork(card));
    }
    return { card };
  }
  async startCard(cardId, input) {
    const body = requireRecord(input, "start request");
    assertKeys(body, ["expectedRevision"], "start request");
    const expectedRevision = readExpectedRevision(body);
    const outcome = await this.mutate((draft) => {
      const result = beginStart(draft, cardId, expectedRevision, this.now(), this.newAttemptId());
      return {
        changed: true,
        value: { card: structuredClone(result.card), start: result.start }
      };
    });
    return {
      card: outcome.card,
      attemptId: outcome.start.attemptId,
      launch: () => this.launchStart(outcome.start)
    };
  }
  async retryStart(cardId, input) {
    const body = requireRecord(input, "retry request");
    assertKeys(body, ["expectedRevision"], "retry request");
    const expectedRevision = readExpectedRevision(body);
    const outcome = await this.mutate((draft) => {
      const result = beginRetryStart(draft, cardId, expectedRevision, this.now(), this.newAttemptId());
      return {
        changed: true,
        value: { card: structuredClone(result.card), start: result.start }
      };
    });
    return {
      card: outcome.card,
      attemptId: outcome.start.attemptId,
      launch: () => this.launchStart(outcome.start)
    };
  }
  async returnToReady(cardId, input) {
    const body = requireRecord(input, "return request");
    assertKeys(body, ["expectedRevision"], "return request");
    const expectedRevision = readExpectedRevision(body);
    const card = await this.mutate((draft) => {
      const result = returnToReady(draft, cardId, expectedRevision, this.now());
      return { changed: result.changed, value: structuredClone(result.card) };
    });
    return { card };
  }
  async deleteCard(cardId, input) {
    const body = input === undefined || input === null ? {} : requireRecord(input, "delete request");
    assertKeys(body, ["expectedRevision"], "delete request");
    let expectedRevision;
    if (Object.prototype.hasOwnProperty.call(body, "expectedRevision")) {
      expectedRevision = readExpectedRevision(body);
    }
    await this.mutate((draft) => {
      const result = deleteCard(draft, cardId, expectedRevision);
      return { changed: result.changed, value: result.card.id };
    });
    return { deletedId: cardId };
  }
  launchStart(start) {
    let task;
    task = this.runStart(start).catch((error) => {
      this.log(`Start task failed for ${start.cardId}: ${logError(error)}`);
    }).finally(() => {
      this.background.delete(task);
    });
    this.background.add(task);
  }
  async runStart(start) {
    let started;
    try {
      const result = await this.host.sessions.start(hostStartInput(start));
      const sessionId = typeof result?.sessionId === "string" ? result.sessionId.trim() : "";
      if (!sessionId)
        throw new Error("OpenChamber returned no session ID.");
      const directory = typeof result.directory === "string" && result.directory.length > 0 ? result.directory : null;
      started = { sessionId, directory };
    } catch (error) {
      const message = describeError(error);
      try {
        await this.mutate((draft) => {
          const result = finishStartFailure(draft, start.cardId, start.attemptId, message, this.now());
          return { changed: result.changed, value: result.changed };
        });
      } catch (storeError) {
        this.log(`Could not record the failed start for ${start.cardId}: ${logError(storeError)}`);
      }
      return;
    }
    try {
      await this.mutate((draft) => {
        const result = finishStartSuccess(draft, start.cardId, start.attemptId, started, this.now());
        if (!result.changed) {
          this.log(`Session ${started.sessionId} started for ${start.cardId}, but the card or attempt no longer exists; the card was not linked.`);
        }
        return { changed: result.changed, value: result.changed };
      });
    } catch (error) {
      this.log(`Session ${started.sessionId} started for ${start.cardId}, but linking it failed: ${logError(error)}`);
    }
  }
  async handleSessionEvent(event) {
    const result = await this.store.mutate((draft) => {
      const applied = applySessionEvent(draft, event, this.now());
      return { changed: applied.changed, value: applied.cardIds };
    });
    if (result.changed)
      this.schedulePublish();
    return { changed: result.changed, cardIds: result.value };
  }
  reconcile() {
    const run = this.reconcileChain.then(() => this.reconcileNow(), () => this.reconcileNow());
    this.reconcileChain = run.then(() => {
      return;
    }, () => {
      return;
    });
    return run;
  }
  async reconcileNow() {
    if (this.store.storageError) {
      throw new KanbanError("STATE_UNREADABLE", this.store.storageError, 409);
    }
    const snapshot = this.store.getState();
    const candidates = snapshot.cards.filter((card) => card.linkedSessionId !== null && (card.column === "in-progress" || card.column === "review")).map((card) => ({ cardId: card.id, title: card.title, sessionId: card.linkedSessionId }));
    const checks = await mapWithConcurrency(candidates, 6, async (candidate) => {
      try {
        const result = await this.host.sessions.status(candidate.sessionId);
        const status = result?.status;
        if (status !== "idle" && status !== "busy" && status !== "waiting") {
          throw new Error(`OpenChamber returned an unknown session status: ${String(status)}`);
        }
        return { ...candidate, status };
      } catch (error) {
        return { ...candidate, error: describeError(error) };
      }
    });
    const successful = checks.filter((check) => check.status !== undefined);
    let changedIds = [];
    if (successful.length > 0) {
      const outcome = await this.store.mutate((draft) => {
        const applied = applyReconcileResults(draft, successful.map((check) => ({ cardId: check.cardId, sessionId: check.sessionId, status: check.status })), this.now());
        return { changed: applied.changed, value: applied.cardIds };
      });
      changedIds = outcome.value;
    }
    const current = this.store.getState();
    const errors = checks.filter((check) => check.error !== undefined).filter((check) => {
      const card = current.cards.find((entry) => entry.id === check.cardId);
      return Boolean(card && card.linkedSessionId === check.sessionId && (card.column === "in-progress" || card.column === "review"));
    }).map((check) => ({
      cardId: check.cardId,
      title: check.title,
      sessionId: check.sessionId,
      error: check.error
    }));
    const notice = errors.length === 0 ? null : errors.length === 1 ? "Couldn't check 1 linked session. That card was left unchanged." : `Couldn't check ${errors.length} linked sessions. Those cards were left unchanged.`;
    this.enqueueEffect(() => this.syncDoneSessionWork());
    this.schedulePublish(true);
    return {
      ok: true,
      checked: candidates.length,
      changed: changedIds.length,
      changedIds,
      errors,
      notice
    };
  }
  enqueueEffect(task) {
    const run = this.effectChain.then(task, task);
    this.effectChain = run.then(() => {
      return;
    }, () => {
      return;
    });
    let tracked;
    tracked = run.catch((error) => {
      this.log(`Background task failed: ${logError(error)}`);
    }).then(() => {
      this.effects.delete(tracked);
    });
    this.effects.add(tracked);
  }
  schedulePublish(rebuildMarks = false) {
    this.enqueueEffect(async () => {
      await this.syncMarksNow(rebuildMarks);
      try {
        await this.host.emit(STATE_CHANGED_TOPIC, { at: this.now() });
      } catch (error) {
        this.log(`Could not notify open panels: ${describeError(error)}`);
      }
    });
  }
  async syncMarksNow(rebuildMarks = false) {
    const desired = new Set(computeDesiredMarkSessions(this.store.getState().cards));
    const sessions = new Set([...desired, ...this.markedSessions]);
    for (const sessionId of sessions) {
      if (desired.has(sessionId)) {
        if (!rebuildMarks && this.markedSessions.has(sessionId))
          continue;
        try {
          await this.host.setMark({ sessionId }, NEEDS_INPUT_MARK);
          this.markedSessions.add(sessionId);
        } catch (error) {
          this.log(`Could not set the sidebar mark for ${sessionId}: ${describeError(error)}`);
        }
      } else {
        try {
          await this.host.setMark({ sessionId }, null);
          this.markedSessions.delete(sessionId);
        } catch (error) {
          this.log(`Could not clear the sidebar mark for ${sessionId}: ${describeError(error)}`);
        }
      }
    }
  }
  async markDoneSessionWork(card) {
    const sessionId = card.linkedSessionId;
    if (!sessionId)
      return;
    try {
      await this.markSessionWorkDone({
        sessionId,
        directory: card.linkedDirectory,
        doneAt: card.doneAt ?? this.now()
      });
      this.workMarkedSessions.add(sessionId);
    } catch (error) {
      this.log(`Could not mark session ${sessionId} as done in OpenChamber: ${describeError(error)}`);
    }
  }
  async syncDoneSessionWork() {
    const cards = this.store.getState().cards.filter((card) => card.column === "done" && card.linkedSessionId !== null && !this.workMarkedSessions.has(card.linkedSessionId));
    if (cards.length === 0)
      return;
    await mapWithConcurrency(cards, 4, async (card) => {
      await this.markDoneSessionWork(card);
    });
  }
  async flushEffects() {
    for (let i = 0;i < 20; i += 1) {
      const pending = [...this.effects];
      if (pending.length === 0)
        break;
      await Promise.all(pending);
    }
    await this.reconcileChain.catch(() => {
      return;
    });
  }
  async flushStarts() {
    while (this.background.size > 0) {
      await Promise.all([...this.background]);
    }
  }
}

// src/service/http.ts
import { timingSafeEqual } from "node:crypto";
import http from "node:http";

// src/service/store.ts
import { mkdir, open, readFile as readFile3, rename, unlink } from "node:fs/promises";
import { join as join3 } from "node:path";
class StateWriteError extends Error {
  constructor(message) {
    super(message);
    this.name = "StateWriteError";
  }
}
function describeError2(error) {
  return error instanceof Error ? error.message : String(error);
}
function isNotFound(error) {
  return typeof error === "object" && error !== null && error.code === "ENOENT";
}

class StateStore {
  dataDir;
  filePath;
  state = emptyState();
  storageProblem = null;
  lockChain = Promise.resolve();
  tempCounter = 0;
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.filePath = join3(dataDir, "state.json");
  }
  get storageError() {
    return this.storageProblem;
  }
  getState() {
    return structuredClone(this.state);
  }
  async load(now) {
    let raw;
    try {
      raw = await readFile3(this.filePath, "utf8");
    } catch (error) {
      if (isNotFound(error)) {
        this.state = emptyState();
        this.storageProblem = null;
        return { interruptedIds: [], storageError: null };
      }
      this.state = emptyState();
      this.storageProblem = `The state file could not be read (${describeError2(error)}). Writes are disabled so the file is not overwritten.`;
      return { interruptedIds: [], storageError: this.storageProblem };
    }
    try {
      const parsed = JSON.parse(raw);
      const state = parseStoredState(parsed);
      const interruptedIds = recoverInterruptedStarts(state, now);
      this.state = state;
      this.storageProblem = null;
      if (interruptedIds.length > 0) {
        try {
          await this.writeStateFile(state);
        } catch (error) {
          this.storageProblem = `A start was recovered after a restart, but the change could not be saved (${describeError2(error)}). Writes are disabled so the file is not overwritten.`;
        }
      }
      return { interruptedIds, storageError: this.storageProblem };
    } catch (error) {
      this.state = emptyState();
      const reason = error instanceof StateFileError ? error.message : describeError2(error);
      this.storageProblem = `The state file could not be read (${reason}). Writes are disabled so the file is not overwritten.`;
      return { interruptedIds: [], storageError: this.storageProblem };
    }
  }
  async mutate(fn) {
    const run = async () => {
      if (this.storageProblem) {
        throw new KanbanError("STATE_UNREADABLE", this.storageProblem, 409);
      }
      const draft = structuredClone(this.state);
      const outcome = fn(draft);
      if (!outcome.changed)
        return { changed: false, value: outcome.value };
      try {
        await this.writeStateFile(draft);
      } catch (error) {
        throw new StateWriteError(`Could not save the board state (${describeError2(error)}). Nothing was changed.`);
      }
      this.state = draft;
      return { changed: true, value: outcome.value };
    };
    const pending = this.lockChain.then(run, run);
    this.lockChain = pending.then(() => {
      return;
    }, () => {
      return;
    });
    return pending;
  }
  async writeStateFile(state) {
    const json = `${JSON.stringify(state, null, 2)}
`;
    await mkdir(this.dataDir, { recursive: true });
    this.tempCounter += 1;
    const tempPath = join3(this.dataDir, `state.json.${process.pid}.${this.tempCounter}.tmp`);
    let handle = null;
    try {
      handle = await open(tempPath, "wx", 384);
      await handle.writeFile(json, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(tempPath, this.filePath);
    } catch (error) {
      if (handle)
        await handle.close().catch(() => {
          return;
        });
      await unlink(tempPath).catch(() => {
        return;
      });
      throw error;
    }
  }
}

// src/service/http.ts
var MAX_BODY_BYTES = 256 * 1024;

class BodyTooLargeError extends Error {
  constructor() {
    super("Request body is too large.");
    this.name = "BodyTooLargeError";
  }
}
function sendJson(res, status, body, extraHeaders = {}) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(text),
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  res.end(text);
}
function isAuthorized(req, token) {
  const header = req.headers.authorization;
  if (typeof header !== "string")
    return false;
  const given = Buffer.from(header, "utf8");
  const expected = Buffer.from(`Bearer ${token}`, "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    let done = false;
    req.on("data", (chunk) => {
      if (done || tooLarge)
        return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        tooLarge = true;
        chunks.length = 0;
        done = true;
        reject(new BodyTooLargeError);
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (done)
        return;
      done = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (error) => {
      if (done)
        return;
      done = true;
      reject(error);
    });
  });
}
async function readJson(req) {
  const text = await readBody(req);
  if (!text.trim())
    return;
  try {
    return JSON.parse(text);
  } catch {
    throw new KanbanError("VALIDATION", "Request body must be valid JSON.", 400);
  }
}
function methodNotAllowed(res, allowed) {
  sendJson(res, 405, { ok: false, code: "METHOD_NOT_ALLOWED", error: `Method not allowed. Use ${allowed.join(" or ")}.` }, { Allow: allowed.join(", ") });
}
async function handleRequest(req, res, options) {
  const { service, token } = options;
  if (!isAuthorized(req, token)) {
    sendJson(res, 401, { ok: false, code: "UNAUTHORIZED", error: "Unauthorized." });
    return;
  }
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const path = url.pathname;
  const method = req.method ?? "GET";
  if (path === "/health") {
    if (method !== "GET")
      return methodNotAllowed(res, ["GET"]);
    sendJson(res, 200, { ok: true, storage: service.store.storageError ? "error" : "ok" });
    return;
  }
  if (path === "/state") {
    if (method !== "GET")
      return methodNotAllowed(res, ["GET"]);
    const snapshot = service.getState();
    const [defaults, agents] = await Promise.all([service.getDefaults(), service.getAgents()]);
    sendJson(res, 200, { ok: true, state: snapshot.state, storageError: snapshot.storageError, defaults, agents });
    return;
  }
  if (path === "/cards") {
    if (method !== "POST")
      return methodNotAllowed(res, ["POST"]);
    const body = await readJson(req);
    const { card } = await service.createCard(body ?? {});
    sendJson(res, 201, { ok: true, card });
    return;
  }
  if (path === "/reconcile") {
    if (method !== "POST")
      return methodNotAllowed(res, ["POST"]);
    await readBody(req);
    const report = await service.reconcile();
    sendJson(res, 200, report);
    return;
  }
  if (path === SESSION_EVENTS_PATH) {
    if (method !== "POST")
      return methodNotAllowed(res, ["POST"]);
    const text = await readBody(req);
    const request = readSessionEventRequest(text);
    if (!request) {
      const result = { ok: false, error: "Not a session event this service understands." };
      sendJson(res, 400, result);
      return;
    }
    try {
      await service.handleSessionEvent({ type: request.event.type, sessionId: request.event.session.id });
      const result = { ok: true };
      sendJson(res, 200, result);
    } catch (error) {
      const result = {
        ok: false,
        error: (error instanceof Error ? error.message : "Could not process the session event.").slice(0, 2000)
      };
      sendJson(res, 200, result);
    }
    return;
  }
  const match = /^\/cards\/([^/]+)(?:\/(transition|start|retry-start|return-to-ready))?$/.exec(path);
  if (match) {
    let cardId;
    try {
      cardId = decodeURIComponent(match[1] ?? "");
    } catch {
      throw new KanbanError("VALIDATION", "Card ID is not valid URL encoding.", 400);
    }
    if (!cardId || cardId.length > 256)
      throw new KanbanError("VALIDATION", "Card ID is invalid.", 400);
    const action = match[2];
    if (!action && method === "PATCH") {
      const body = await readJson(req);
      const { card } = await service.patchCard(cardId, body);
      sendJson(res, 200, { ok: true, card });
      return;
    }
    if (!action && method === "DELETE") {
      const body = await readJson(req);
      const result = await service.deleteCard(cardId, body);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }
    if (action && method === "POST") {
      const body = await readJson(req);
      if (action === "transition") {
        const { card } = await service.transition(cardId, body);
        sendJson(res, 200, { ok: true, card });
        return;
      }
      if (action === "start" || action === "retry-start") {
        const outcome = action === "start" ? await service.startCard(cardId, body) : await service.retryStart(cardId, body);
        sendJson(res, 202, { ok: true, card: outcome.card, attemptId: outcome.attemptId });
        outcome.launch();
        return;
      }
      if (action === "return-to-ready") {
        const { card } = await service.returnToReady(cardId, body);
        sendJson(res, 200, { ok: true, card });
        return;
      }
    }
    methodNotAllowed(res, action ? ["POST"] : ["PATCH", "DELETE"]);
    return;
  }
  sendJson(res, 404, { ok: false, code: "NOT_FOUND", error: "Route not found." });
}
function errorResponse(error) {
  if (error instanceof KanbanError) {
    return { status: error.status, body: { ok: false, code: error.code, error: error.message } };
  }
  if (error instanceof BodyTooLargeError) {
    return { status: 413, body: { ok: false, code: "PAYLOAD_TOO_LARGE", error: error.message } };
  }
  if (error instanceof StateWriteError) {
    return { status: 500, body: { ok: false, code: "STORAGE_WRITE_FAILED", error: error.message } };
  }
  return { status: 500, body: { ok: false, code: "INTERNAL", error: "Something went wrong in the Kanban service." } };
}
function createHttpServer(options) {
  const log = options.log ?? ((message) => console.error(`[kanban-board] ${message}`));
  return http.createServer((req, res) => {
    handleRequest(req, res, options).catch((error) => {
      if (!(error instanceof KanbanError) && !(error instanceof BodyTooLargeError)) {
        log(`Request ${req.method ?? "?"} ${req.url ?? "?"} failed: ${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      }
      if (res.headersSent) {
        res.destroy();
        return;
      }
      const mapped = errorResponse(error);
      sendJson(res, mapped.status, mapped.body);
    });
  });
}

// src/service/main.ts
var port = Number(process.env.OPENCHAMBER_SERVICE_PORT);
var token = process.env.OPENCHAMBER_SERVICE_TOKEN ?? "";
var dataDir = process.env.OPENCHAMBER_SERVICE_DATA_DIR ?? "";
if (!Number.isInteger(port) || port <= 0 || port > 65535 || !token || !dataDir) {
  console.error("OPENCHAMBER_SERVICE_PORT, OPENCHAMBER_SERVICE_TOKEN and OPENCHAMBER_SERVICE_DATA_DIR are required.");
  process.exit(1);
}
var host = createServiceHost({ env: process.env });
var store = new StateStore(dataDir);
var service = new KanbanService({ store, host });
await service.init();
var server = createHttpServer({ service, token });
await new Promise((resolve, reject) => {
  const onError = (error) => reject(error);
  server.once("error", onError);
  server.listen(port, "127.0.0.1", () => {
    server.removeListener("error", onError);
    resolve();
  });
});
service.afterListen();
var shutdown = () => {
  server.close(() => process.exit(0));
  server.closeAllConnections?.();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
console.log(`Kanban Board service listening on 127.0.0.1:${port}`);
