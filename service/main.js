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
var ATTACHMENTS_MAX = 8;
var ATTACHMENT_FILENAME_MAX = 200;
var ATTACHMENT_MIME_MAX = 100;
var ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
var ATTACHMENTS_TOTAL_MAX_BYTES = 25 * 1024 * 1024;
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
function cleanAttachmentFilename(value, fallback = "") {
  if (typeof value !== "string")
    throw new KanbanError("VALIDATION", "Attachment filename must be text.", 400);
  let name = value.replace(/[\u0000-\u001f\u007f]/g, "").replace(/\\/g, "/").split("/").pop()?.trim() ?? "";
  if (!name || name === "." || name === "..") {
    name = fallback.trim();
    if (!name)
      throw new KanbanError("VALIDATION", "Attachment filename is required.", 400);
  }
  if (name.length > ATTACHMENT_FILENAME_MAX) {
    const dot = name.lastIndexOf(".");
    const extension = dot > 0 && name.length - dot <= 16 ? name.slice(dot) : "";
    name = `${name.slice(0, ATTACHMENT_FILENAME_MAX - extension.length).trimEnd()}${extension}`;
  }
  return name;
}
function cleanAttachmentMimeType(value) {
  if (value === null || value === undefined)
    return "application/octet-stream";
  if (typeof value !== "string")
    throw new KanbanError("VALIDATION", "Attachment type must be text.", 400);
  const mimeType = value.trim().toLowerCase();
  if (!mimeType)
    return "application/octet-stream";
  if (mimeType.length > ATTACHMENT_MIME_MAX || !/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/.test(mimeType)) {
    throw new KanbanError("VALIDATION", "Attachment type is invalid.", 400);
  }
  return mimeType;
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
function addCardAttachment(state, cardId, input, expectedRevision, now) {
  const card = requireCard(state, cardId);
  if (card.column !== "draft") {
    throw new KanbanError("CARD_LOCKED", "Attachments are locked. Move the card back to Draft to edit them.", 409);
  }
  if (expectedRevision !== undefined)
    assertRevision(card, expectedRevision);
  const id = typeof input.id === "string" ? input.id.trim() : "";
  if (!id || id.length > 256 || !/^[A-Za-z0-9_-]+$/.test(id)) {
    throw new KanbanError("VALIDATION", "Attachment ID is invalid.", 400);
  }
  const filename = cleanAttachmentFilename(input.filename);
  const mimeType = cleanAttachmentMimeType(input.mimeType);
  if (typeof input.size !== "number" || !Number.isInteger(input.size) || input.size <= 0) {
    throw new KanbanError("VALIDATION", "Attachment is empty.", 400);
  }
  if (input.size > ATTACHMENT_MAX_BYTES) {
    throw new KanbanError("ATTACHMENT_TOO_LARGE", `Attachments can be at most ${ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB each.`, 413);
  }
  const existing = card.attachments ?? [];
  if (existing.some((attachment) => attachment.id === id)) {
    throw new KanbanError("VALIDATION", "That attachment is already on this card.", 400);
  }
  if (existing.length >= ATTACHMENTS_MAX) {
    throw new KanbanError("TOO_MANY_ATTACHMENTS", `A card can have at most ${ATTACHMENTS_MAX} attachments.`, 400);
  }
  const totalSize = existing.reduce((sum, attachment) => sum + attachment.size, 0) + input.size;
  if (totalSize > ATTACHMENTS_TOTAL_MAX_BYTES) {
    throw new KanbanError("ATTACHMENTS_TOO_LARGE", `Attachments can total at most ${ATTACHMENTS_TOTAL_MAX_BYTES / (1024 * 1024)} MB per card.`, 413);
  }
  const attachment = { id, filename, mimeType, size: input.size };
  card.attachments = [...existing, attachment];
  touch(card, now);
  return { card, attachment: { ...attachment }, changed: true };
}
function removeCardAttachment(state, cardId, attachmentId, expectedRevision, now) {
  const card = requireCard(state, cardId);
  if (card.column !== "draft") {
    throw new KanbanError("CARD_LOCKED", "Attachments are locked. Move the card back to Draft to edit them.", 409);
  }
  if (expectedRevision !== undefined)
    assertRevision(card, expectedRevision);
  const existing = card.attachments ?? [];
  const removed = existing.find((attachment) => attachment.id === attachmentId);
  if (!removed)
    throw new KanbanError("NOT_FOUND", "That attachment no longer exists.", 404);
  const next = existing.filter((attachment) => attachment.id !== attachmentId);
  if (next.length > 0)
    card.attachments = next;
  else
    delete card.attachments;
  touch(card, now);
  return { card, removed: { ...removed }, changed: true };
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
function snapshotAttachments(attachments) {
  return (attachments ?? []).map((attachment) => ({ ...attachment }));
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
    agent: card.agent,
    attachments: snapshotAttachments(card.attachments)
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
function applySessionDeleted(state, sessionId) {
  const id = typeof sessionId === "string" ? sessionId.trim() : "";
  if (!id)
    return { changed: false, removedIds: [] };
  const removedIds = [];
  const kept = [];
  for (const card of state.cards) {
    if (card.linkedSessionId === id)
      removedIds.push(card.id);
    else
      kept.push(card);
  }
  if (removedIds.length === 0)
    return { changed: false, removedIds: [] };
  state.cards = kept;
  return { changed: true, removedIds };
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
function importedTitle(value) {
  const trimmed = value.trim();
  if (!trimmed)
    return "Untitled session";
  return trimmed.slice(0, TITLE_MAX);
}
function sessionCardTitle(value) {
  const trimmed = typeof value === "string" ? value.trim() : "";
  if (!trimmed)
    return null;
  return trimmed.slice(0, TITLE_MAX);
}
function importedProject(value) {
  try {
    return cleanProject(value);
  } catch {
    return { ...CHATS_SCOPE };
  }
}
function safeCleanModel(value) {
  try {
    return cleanModel(value);
  } catch {
    return null;
  }
}
function safeCleanVariant(value) {
  try {
    return cleanVariant(value);
  } catch {
    return null;
  }
}
function safeCleanAgent(value) {
  try {
    return cleanAgent(value);
  } catch {
    return null;
  }
}
function applySessionSync(state, sessions, ctx) {
  const sessionsById = new Map;
  for (const session of sessions) {
    const id = typeof session.sessionId === "string" ? session.sessionId.trim() : "";
    if (!id || id.length > SESSION_ID_MAX)
      continue;
    sessionsById.set(id, session);
  }
  const targetIds = new Set(sessionsById.keys());
  const changedIds = new Set;
  const removedIds = [];
  const createdIds = [];
  const existingSessionIds = ctx.existingSessionIds;
  const recentlyLinked = (card) => ctx.syncStartedAt !== undefined && card.linkedAt !== null && card.linkedAt >= ctx.syncStartedAt;
  const keptCards = [];
  for (const card of state.cards) {
    if (card.imported && (card.linkedSessionId === null || !targetIds.has(card.linkedSessionId))) {
      removedIds.push(card.id);
      continue;
    }
    if (existingSessionIds && card.linkedSessionId !== null && !existingSessionIds.has(card.linkedSessionId) && !recentlyLinked(card)) {
      removedIds.push(card.id);
      continue;
    }
    keptCards.push(card);
  }
  if (removedIds.length > 0)
    state.cards = keptCards;
  for (const card of state.cards) {
    if (card.linkedSessionId === null)
      continue;
    const session = sessionsById.get(card.linkedSessionId);
    if (!session)
      continue;
    let changed = false;
    const directory = session.directory && session.directory.length <= DIRECTORY_MAX ? session.directory : null;
    if (directory !== null && card.linkedDirectory !== directory) {
      card.linkedDirectory = directory;
      changed = true;
    }
    const created = session.createdAt ?? ctx.now;
    if (session.workState === "done") {
      if (card.column === "review" || card.column === "in-progress") {
        card.column = "done";
        card.reviewReason = null;
        card.startAttempt = null;
        card.startedAt = card.startedAt ?? created;
        card.linkedAt = card.linkedAt ?? created;
        card.doneAt = session.doneAt ?? session.updatedAt ?? ctx.now;
        changed = true;
      }
    } else if (card.column === "done") {
      card.column = "review";
      card.reviewReason = "finished";
      card.doneAt = null;
      card.startAttempt = null;
      card.startedAt = card.startedAt ?? created;
      card.linkedAt = card.linkedAt ?? created;
      changed = true;
    }
    if (changed) {
      touch(card, ctx.now);
      changedIds.add(card.id);
    }
  }
  const ordered = [...sessionsById.values()].sort((left, right) => (right.updatedAt ?? 0) - (left.updatedAt ?? 0));
  const newCards = [];
  for (const session of ordered) {
    const sessionId = session.sessionId.trim();
    if (state.cards.some((card) => card.linkedSessionId === sessionId) || newCards.some((card) => card.linkedSessionId === sessionId)) {
      continue;
    }
    const created = session.createdAt ?? ctx.now;
    const done = session.workState === "done";
    const directory = session.directory && session.directory.length <= DIRECTORY_MAX ? session.directory : null;
    const card = {
      id: `card_${ctx.newId()}`,
      title: importedTitle(session.title),
      prompt: "",
      column: done ? "done" : "review",
      project: importedProject(session.project),
      model: safeCleanModel(session.model),
      variant: safeCleanVariant(session.variant),
      agent: safeCleanAgent(session.agent),
      linkedSessionId: sessionId,
      linkedDirectory: directory,
      linkedAt: created,
      reviewReason: done ? null : "finished",
      startAttempt: null,
      createdAt: created,
      updatedAt: ctx.now,
      startedAt: created,
      doneAt: done ? session.doneAt ?? session.updatedAt ?? ctx.now : null,
      revision: 1,
      imported: true
    };
    newCards.push(card);
    createdIds.push(card.id);
  }
  if (newCards.length > 0) {
    state.cards.unshift(...newCards);
    for (const card of newCards)
      changedIds.add(card.id);
  }
  for (const id of removedIds)
    changedIds.add(id);
  return {
    changed: removedIds.length > 0 || createdIds.length > 0 || changedIds.size > 0,
    changedIds: [...changedIds],
    createdIds,
    removedIds
  };
}
function applySessionTitleSync(state, sessionTitles, now) {
  const changedIds = [];
  for (const card of state.cards) {
    if (!card.linkedSessionId)
      continue;
    const title = sessionCardTitle(sessionTitles.get(card.linkedSessionId));
    if (title === null || title === card.title)
      continue;
    card.title = title;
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
function storedAttachments(value, name) {
  if (value === undefined || value === null)
    return [];
  if (!Array.isArray(value))
    fail(`${name} must be an array.`);
  if (value.length > ATTACHMENTS_MAX)
    fail(`${name} has too many attachments.`);
  const ids = new Set;
  const attachments = [];
  let totalSize = 0;
  for (let index = 0;index < value.length; index += 1) {
    const raw = value[index];
    const where = `${name}[${index}]`;
    if (!isRecord(raw))
      fail(`${where} must be an object.`);
    const id = raw.id;
    if (typeof id !== "string" || !id.trim() || id.length > 256 || !/^[A-Za-z0-9_-]+$/.test(id)) {
      fail(`${where}.id is invalid.`);
    }
    if (ids.has(id))
      fail(`${name} has a duplicate attachment id: ${id}.`);
    ids.add(id);
    let filename;
    let mimeType;
    try {
      filename = cleanAttachmentFilename(raw.filename);
      mimeType = cleanAttachmentMimeType(raw.mimeType);
    } catch (error) {
      fail(`${where}: ${error instanceof Error ? error.message : "invalid attachment."}`);
    }
    const size = raw.size;
    if (typeof size !== "number" || !Number.isInteger(size) || size <= 0 || size > ATTACHMENT_MAX_BYTES) {
      fail(`${where}.size is invalid.`);
    }
    totalSize += size;
    if (totalSize > ATTACHMENTS_TOTAL_MAX_BYTES)
      fail(`${name} is too large.`);
    attachments.push({ id, filename, mimeType, size });
  }
  return attachments;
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
  if (value.imported !== undefined && typeof value.imported !== "boolean") {
    fail(`${where}.imported must be true or false.`);
  }
  const imported = value.imported === true;
  const rawPrompt = value.prompt;
  if (typeof rawPrompt !== "string")
    fail(`${where}.prompt must be text.`);
  if (rawPrompt.length > PROMPT_MAX)
    fail(`${where}.prompt is too long.`);
  if (cardColumn !== "draft" && !imported && !rawPrompt.trim())
    fail(`${where}.prompt cannot be empty outside Draft.`);
  const attachments = storedAttachments(value.attachments, `${where}.attachments`);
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
    revision,
    ...imported ? { imported: true } : {},
    ...attachments.length > 0 ? { attachments } : {}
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
  const rawSidebarSyncSince = value.sidebarSyncSince;
  let sidebarSyncSince;
  if (rawSidebarSyncSince !== undefined) {
    if (typeof rawSidebarSyncSince !== "number" || !Number.isFinite(rawSidebarSyncSince) || rawSidebarSyncSince < 0) {
      fail("sidebarSyncSince must be a timestamp.");
    }
    sidebarSyncSince = rawSidebarSyncSince;
  }
  return {
    schemaVersion: SCHEMA_VERSION,
    lastUsedProject,
    cards,
    ...sidebarSyncSince !== undefined ? { sidebarSyncSince } : {}
  };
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

// src/service/attachments.ts
import { mkdir, open, readFile as readFile3, rename, unlink } from "node:fs/promises";
import { join as join3 } from "node:path";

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
function dictationProvider(value) {
  if (value === "opencode")
    return "opencode";
  if (value === "openai-compatible" || value === "server")
    return "openai-compatible";
  return "local";
}
function parseOpenChamberDictationSettings(text) {
  const defaults = {
    enabled: true,
    provider: "local",
    language: null,
    localModel: null,
    vocabulary: null,
    opencodeModel: null,
    serverUrl: null,
    serverModel: null,
    endpointPath: null,
    keyProvider: null,
    prompt: null,
    correctTranscript: false
  };
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return defaults;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed))
    return defaults;
  const record = parsed;
  return {
    enabled: record.dictationEnabled !== false,
    provider: dictationProvider(record.sttProvider),
    language: cleanDefault(record.sttLanguage),
    localModel: cleanDefault(record.sttLocalModel),
    vocabulary: cleanDefault(record.sttLocalVocabulary),
    opencodeModel: cleanDefault(record.sttOpencodeModel),
    serverUrl: cleanDefault(record.sttServerUrl),
    serverModel: cleanDefault(record.sttModel),
    endpointPath: cleanDefault(record.sttEndpointPath),
    keyProvider: cleanDefault(record.sttKeyProvider),
    prompt: cleanDefault(record.sttPrompt),
    correctTranscript: record.sttCorrectTranscript === true
  };
}
async function readOpenChamberDictationSettings(settingsPath = openChamberSettingsPath()) {
  try {
    return parseOpenChamberDictationSettings(await readFile2(settingsPath, "utf8"));
  } catch {
    return parseOpenChamberDictationSettings("");
  }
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

// src/service/attachments.ts
var SAFE_ATTACHMENT_ID = /^[A-Za-z0-9_-]{1,200}$/;
function isNotFound(error) {
  return typeof error === "object" && error !== null && error.code === "ENOENT";
}
function describeError(error) {
  return error instanceof Error && error.message.trim() ? error.message.trim() : String(error);
}

class AttachmentStore {
  dir;
  tempCounter = 0;
  constructor(dataDir) {
    this.dir = join3(dataDir, "attachments");
  }
  filePath(id) {
    if (!SAFE_ATTACHMENT_ID.test(id))
      throw new Error("Invalid attachment ID.");
    return join3(this.dir, id);
  }
  async write(id, bytes) {
    const target = this.filePath(id);
    await mkdir(this.dir, { recursive: true });
    this.tempCounter += 1;
    const temp = join3(this.dir, `.${id}.${process.pid}.${this.tempCounter}.tmp`);
    let handle = null;
    try {
      handle = await open(temp, "wx", 384);
      await handle.writeFile(bytes);
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(temp, target);
    } catch (error) {
      if (handle)
        await handle.close().catch(() => {
          return;
        });
      await unlink(temp).catch(() => {
        return;
      });
      throw error;
    }
  }
  async read(id) {
    return readFile3(this.filePath(id));
  }
  async remove(id) {
    try {
      await unlink(this.filePath(id));
    } catch (error) {
      if (!isNotFound(error))
        throw error;
    }
  }
}
function localSessionCreateBody(start) {
  const body = {
    projectId: start.project.id,
    title: start.title
  };
  if (start.model)
    body.model = `${start.model.providerID}/${start.model.modelID}`;
  if (start.variant)
    body.variant = start.variant;
  if (start.agent)
    body.agent = start.agent;
  return body;
}
function promptFilesFromAttachments(files) {
  return files.map((file) => ({
    uri: `data:${file.mimeType};base64,${Buffer.from(file.data).toString("base64")}`,
    name: file.filename
  }));
}
function localApiErrorDetail(parsed, text) {
  if (isRecord(parsed)) {
    const error = parsed.error;
    if (typeof error === "string" && error.trim())
      return error.trim();
    if (isRecord(error) && typeof error.message === "string" && error.message.trim())
      return error.message.trim();
    if (typeof parsed.message === "string" && parsed.message.trim())
      return parsed.message.trim();
  }
  return text.trim().slice(0, 300);
}
async function postLocalJson(fetchImpl, url, body, timeoutMs) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    const name = error instanceof Error ? error.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new Error("OpenChamber's local API timed out.");
    }
    throw new Error(`OpenChamber's local API is unreachable: ${describeError(error)}`);
  }
  const text = await response.text().catch(() => "");
  let parsed = null;
  if (text.trim()) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }
  if (!response.ok) {
    const detail = localApiErrorDetail(parsed, text);
    throw new Error(`OpenChamber answered HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  if (text.trim() && parsed === null) {
    throw new Error("OpenChamber returned invalid JSON from its local API.");
  }
  return parsed;
}
function createOpenChamberAttachmentSessionStarter(options = {}) {
  const fetchImpl = options.fetch ?? fetch;
  const settingsPath = options.settingsPath ?? openChamberSettingsPath();
  const createTimeoutMs = options.createTimeoutMs ?? 60000;
  const promptTimeoutMs = options.promptTimeoutMs ?? 120000;
  return async (start, files) => {
    const port = await readOpenChamberLocalPort(settingsPath);
    if (port === null) {
      throw new Error("OpenChamber desktop port is not available in settings.json.");
    }
    const base = `http://127.0.0.1:${port}`;
    const created = await postLocalJson(fetchImpl, `${base}/api/openchamber/sessions`, localSessionCreateBody(start), createTimeoutMs);
    if (!isRecord(created))
      throw new Error("OpenChamber returned an invalid session response.");
    const sessionId = typeof created.sessionId === "string" ? created.sessionId.trim() : "";
    if (!sessionId)
      throw new Error("OpenChamber returned no session ID.");
    const directory = typeof created.directory === "string" && created.directory.length > 0 ? created.directory : null;
    const promptBody = {
      text: start.prompt,
      files: promptFilesFromAttachments(files)
    };
    const query = directory ? `?directory=${encodeURIComponent(directory)}` : "";
    try {
      await postLocalJson(fetchImpl, `${base}/api/session/${encodeURIComponent(sessionId)}/prompt${query}`, promptBody, promptTimeoutMs);
    } catch (error) {
      throw new Error(`Session ${sessionId} was created, but its prompt with attachments could not be sent: ${describeError(error)}`);
    }
    return { sessionId, directory };
  };
}

// src/service/models.ts
import { readFile as readFile4 } from "node:fs/promises";
var EMPTY_MODEL_CATALOG = { defaultModel: null, variants: {} };
function trimmed(value) {
  return typeof value === "string" ? value.trim() : "";
}
function modelCatalogKey(providerID, modelID) {
  return `${providerID}/${modelID}`;
}
function catalogRowKey(row) {
  const providerID = trimmed(row.providerID);
  const modelID = trimmed(row.modelID) || trimmed(row.id);
  if (!providerID || !modelID)
    return null;
  return modelCatalogKey(providerID, modelID);
}
function catalogVariantIDs(raw) {
  let entries;
  if (Array.isArray(raw)) {
    entries = raw;
  } else if (isRecord(raw)) {
    entries = Object.keys(raw);
  } else {
    return [];
  }
  const variants = [];
  const seen = new Set;
  for (const entry of entries) {
    const id = typeof entry === "string" ? entry.trim() : isRecord(entry) ? trimmed(entry.id) || trimmed(entry.name) : "";
    if (!id || id.length > VARIANT_MAX || seen.has(id))
      continue;
    seen.add(id);
    variants.push(id);
  }
  return variants;
}
function parseOpenChamberModelCatalog(modelsPayload, defaultModelPayload) {
  const rows = Array.isArray(modelsPayload) ? modelsPayload : isRecord(modelsPayload) && Array.isArray(modelsPayload.data) ? modelsPayload.data : [];
  const variants = {};
  for (const raw of rows) {
    if (!isRecord(raw))
      continue;
    const key = catalogRowKey(raw);
    if (!key)
      continue;
    const ids = catalogVariantIDs(raw.variants);
    const existing = variants[key];
    if (!existing) {
      variants[key] = ids;
      continue;
    }
    for (const id of ids) {
      if (!existing.includes(id))
        existing.push(id);
    }
  }
  const defaultRow = isRecord(defaultModelPayload) && isRecord(defaultModelPayload.data) ? defaultModelPayload.data : isRecord(defaultModelPayload) ? defaultModelPayload : null;
  return {
    defaultModel: defaultRow ? catalogRowKey(defaultRow) : null,
    variants
  };
}
async function fetchJson(fetchImpl, url, timeoutMs) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    throw new Error(`OpenChamber's local API is unreachable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const text = await response.text().catch(() => "");
  if (!response.ok) {
    const detail = text.trim().slice(0, 200);
    throw new Error(`OpenChamber answered HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new Error("OpenChamber returned invalid JSON from its local API.");
  }
}
async function readOpenChamberModelCatalog(options = {}) {
  const settingsPath = options.settingsPath ?? openChamberSettingsPath();
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 4000;
  let settingsText = null;
  try {
    settingsText = await readFile4(settingsPath, "utf8");
  } catch {
    settingsText = null;
  }
  const port = settingsText ? parseOpenChamberDesktopPort(settingsText) : null;
  if (port === null) {
    throw new Error("OpenChamber desktop port is not available in settings.json.");
  }
  const base = `http://127.0.0.1:${port}`;
  const [models, defaultModel] = await Promise.all([
    fetchJson(fetchImpl, `${base}/api/model`, timeoutMs),
    fetchJson(fetchImpl, `${base}/api/model/default`, timeoutMs).catch(() => null)
  ]);
  return parseOpenChamberModelCatalog(models, defaultModel);
}

// src/service/sessions.ts
import { readFile as readFile5 } from "node:fs/promises";
import { dirname, join as join4 } from "node:path";
function asTrimmedString(value) {
  return typeof value === "string" ? value.trim() : "";
}
function asTimestamp(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}
function normalizePath(value) {
  let normalized = value.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (/^[a-zA-Z]:\//.test(normalized))
    normalized = normalized.toLowerCase();
  return normalized;
}
function basenameFromPath(value) {
  const normalized = value.trim().replace(/[\\/]+$/, "");
  if (!normalized)
    return "";
  const parts = normalized.split(/[\\/]/);
  return parts[parts.length - 1] ?? "";
}
function parseSyncSettingsRecord(text, dataDir) {
  const chatRoot = join4(dataDir, "chats");
  if (!text) {
    return { projects: [], sessionWorkEnabled: true, sessionWorkIncludesPinned: false, chatRoot };
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { projects: [], sessionWorkEnabled: true, sessionWorkIncludesPinned: false, chatRoot };
  }
  if (!isRecord(parsed)) {
    return { projects: [], sessionWorkEnabled: true, sessionWorkIncludesPinned: false, chatRoot };
  }
  const projects = [];
  if (Array.isArray(parsed.projects)) {
    for (const entry of parsed.projects) {
      if (!isRecord(entry))
        continue;
      const id = asTrimmedString(entry.id);
      const projectPath = asTrimmedString(entry.path);
      if (!id || !projectPath || id.length > PROJECT_ID_MAX || projectPath.length > DIRECTORY_MAX)
        continue;
      const configuredLabel = asTrimmedString(entry.label) || asTrimmedString(entry.name);
      const label = (configuredLabel || basenameFromPath(projectPath) || projectPath).slice(0, PROJECT_LABEL_MAX);
      projects.push({ id, path: projectPath, label });
    }
  }
  return {
    projects,
    sessionWorkEnabled: parsed.sessionWorkEnabled !== false,
    sessionWorkIncludesPinned: parsed.sessionWorkIncludesPinned === true,
    chatRoot
  };
}
function isInChatDirectory(directory, chatRoot) {
  if (!directory)
    return false;
  const target = normalizePath(directory);
  const root = normalizePath(chatRoot);
  return Boolean(root) && (target === root || target.startsWith(`${root}/`));
}
function isChildSession(item) {
  const parentID = asTrimmedString(item.parentID);
  if (parentID)
    return true;
  const metadata = isRecord(item.metadata) ? item.metadata : null;
  const openchamber = metadata && isRecord(metadata.openchamber) ? metadata.openchamber : null;
  if (!openchamber)
    return false;
  const kind = openchamber.kind;
  if (kind !== "workflow-agent" && kind !== "operator-child")
    return false;
  if (kind === "operator-child" && isRecord(openchamber.remoteOwner))
    return false;
  return Boolean(asTrimmedString(openchamber.parentID));
}
function isPinned(openchamber) {
  if (!openchamber || !isRecord(openchamber.pinned))
    return false;
  return typeof openchamber.pinned.at === "number";
}
function safeModel(raw) {
  if (!isRecord(raw))
    return null;
  const providerID = asTrimmedString(raw.providerID);
  const modelID = asTrimmedString(raw.id) || asTrimmedString(raw.modelID);
  if (!providerID || !modelID)
    return null;
  return {
    providerID: providerID.slice(0, MODEL_PROVIDER_MAX),
    modelID: modelID.slice(0, MODEL_ID_MAX)
  };
}
function resolveProjectScope(canonical, directory, projectId, config) {
  const candidates = [canonical, directory].filter(Boolean);
  for (const candidate of candidates) {
    if (isInChatDirectory(candidate, config.chatRoot))
      return { ...CHATS_SCOPE };
  }
  const normalizedCanonical = normalizePath(canonical);
  const normalizedDirectory = normalizePath(directory);
  let best = null;
  let bestLength = -1;
  for (const project of config.projects) {
    const base = normalizePath(project.path);
    if (!base)
      continue;
    const matches = [normalizedCanonical, normalizedDirectory].some((target) => target === base || target.length > base.length && target.startsWith(`${base}/`));
    if (!matches)
      continue;
    const exact = normalizedCanonical === base || normalizedDirectory === base;
    const score = exact ? base.length + 1e6 : base.length;
    if (score > bestLength) {
      best = project;
      bestLength = score;
    }
  }
  if (best)
    return { id: best.id, label: best.label };
  const base = canonical || directory || projectId;
  if (!base)
    return { ...CHATS_SCOPE };
  const label = (basenameFromPath(base) || "Project").slice(0, PROJECT_LABEL_MAX);
  const id = `path_${Buffer.from(base, "utf8").toString("base64url")}`.slice(0, PROJECT_ID_MAX);
  return { id, label };
}
function parseOpenCodeProjects(data) {
  const rows = Array.isArray(data) ? data : isRecord(data) && Array.isArray(data.data) ? data.data : null;
  if (!rows)
    return [];
  const projects = [];
  for (const row of rows) {
    if (!isRecord(row))
      continue;
    const id = asTrimmedString(row.id);
    const canonical = asTrimmedString(row.canonical);
    if (!id || !canonical)
      continue;
    projects.push({ id, canonical });
  }
  return projects;
}
var SIDEBAR_SKIPPED_KINDS = new Set(["review", "btw", "scheduled"]);
function collectSessionRows(items, projects, config) {
  const canonicalByProjectId = new Map;
  for (const project of projects)
    canonicalByProjectId.set(project.id, project.canonical);
  const seen = new Set;
  const rows = [];
  for (const raw of items) {
    if (!isRecord(raw))
      continue;
    const sessionId = asTrimmedString(raw.id);
    if (!sessionId || sessionId.length > SESSION_ID_MAX || seen.has(sessionId))
      continue;
    if (isChildSession(raw))
      continue;
    const location = isRecord(raw.location) ? raw.location : null;
    const directory = asTrimmedString(location?.directory) || asTrimmedString(raw.directory);
    if (directory.length > DIRECTORY_MAX)
      continue;
    const time = isRecord(raw.time) ? raw.time : null;
    if (typeof time?.archived === "number" && time.archived > 0)
      continue;
    const metadata = isRecord(raw.metadata) ? raw.metadata : null;
    const openchamber = metadata && isRecord(metadata.openchamber) ? metadata.openchamber : null;
    const work = openchamber && isRecord(openchamber.work) ? openchamber.work : null;
    const state = work?.state;
    const workState = state === "open" || state === "done" ? state : null;
    const projectId = asTrimmedString(raw.projectID);
    const canonical = projectId && canonicalByProjectId.get(projectId) || directory;
    const project = resolveProjectScope(canonical, directory, projectId, config);
    const modelRaw = isRecord(raw.model) ? raw.model : null;
    const variant = asTrimmedString(modelRaw?.variant).slice(0, VARIANT_MAX) || null;
    const agent = asTrimmedString(raw.agent).slice(0, AGENT_MAX) || null;
    const kind = asTrimmedString(openchamber?.kind);
    const startedByExtension = asTrimmedString(openchamber?.startedByExtension);
    seen.add(sessionId);
    rows.push({
      sessionId,
      title: asTrimmedString(raw.title),
      directory,
      project,
      workState,
      doneAt: asTimestamp(work?.doneAt),
      createdAt: asTimestamp(time?.created),
      updatedAt: asTimestamp(time?.updated),
      model: safeModel(modelRaw),
      variant,
      agent,
      pinned: isPinned(openchamber),
      chatDirectory: isInChatDirectory(directory, config.chatRoot),
      sidebarEligible: startedByExtension.length === 0 && !SIDEBAR_SKIPPED_KINDS.has(kind)
    });
  }
  return rows;
}
function syncedFromRow(row, workState, doneAt = row.doneAt) {
  return {
    sessionId: row.sessionId,
    title: row.title,
    directory: row.directory || null,
    project: row.project,
    workState,
    doneAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    model: row.model,
    variant: row.variant,
    agent: row.agent
  };
}
function mapWorkSessions(rows, config) {
  const synced = [];
  for (const row of rows) {
    if (row.chatDirectory)
      continue;
    if (row.workState === null)
      continue;
    if (row.workState === "open") {
      if (!config.sessionWorkEnabled)
        continue;
      if (!config.sessionWorkIncludesPinned && row.pinned)
        continue;
    }
    synced.push(syncedFromRow(row, row.workState));
  }
  return synced;
}
function mapSidebarTrackedSessions(rows, workSessions) {
  const workIds = new Set(workSessions.map((session) => session.sessionId));
  const sessions = [];
  let latestCreatedAt = null;
  for (const row of rows) {
    if (!row.sidebarEligible)
      continue;
    if (row.createdAt !== null && (latestCreatedAt === null || row.createdAt > latestCreatedAt)) {
      latestCreatedAt = row.createdAt;
    }
    if (row.createdAt === null)
      continue;
    if (workIds.has(row.sessionId))
      continue;
    const done = row.workState === "done";
    sessions.push(syncedFromRow(row, done ? "done" : "open", done ? row.doneAt ?? row.updatedAt ?? null : null));
  }
  return { sessions, latestCreatedAt };
}
async function fetchJson2(fetchImpl, url, timeoutMs) {
  let response;
  try {
    response = await fetchImpl(url, {
      method: "GET",
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    throw new Error(`OpenChamber's local API is unreachable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const text = await response.text().catch(() => "");
  if (!response.ok) {
    const detail = text.trim().slice(0, 200);
    throw new Error(`OpenChamber answered HTTP ${response.status}${detail ? `: ${detail}` : ""}`);
  }
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    throw new Error("OpenChamber returned invalid JSON from its local API.");
  }
}
async function fetchAllSessionItems(port, fetchImpl, timeoutMs) {
  const items = [];
  const seenCursors = new Set;
  let cursor = null;
  for (let page = 0;page < 100; page += 1) {
    const url = `http://127.0.0.1:${port}/api/session?limit=200${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ""}`;
    const data = await fetchJson2(fetchImpl, url, timeoutMs);
    let rows;
    let nextCursor = null;
    if (Array.isArray(data)) {
      rows = data;
    } else if (isRecord(data) && Array.isArray(data.data)) {
      rows = data.data;
      const responseCursor = isRecord(data.cursor) ? data.cursor : null;
      nextCursor = typeof responseCursor?.next === "string" && responseCursor.next ? responseCursor.next : null;
    } else {
      throw new Error("OpenChamber session list has an unknown shape.");
    }
    items.push(...rows);
    if (rows.length === 0 || !nextCursor)
      return { items, complete: true };
    if (seenCursors.has(nextCursor))
      return { items, complete: false };
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }
  return { items, complete: false };
}
function mapOpenChamberSessionIds(items) {
  const ids = new Set;
  for (const raw of items) {
    if (!isRecord(raw))
      continue;
    const sessionId = asTrimmedString(raw.id);
    if (!sessionId || sessionId.length > SESSION_ID_MAX)
      continue;
    ids.add(sessionId);
  }
  return ids;
}
function mapOpenChamberSessionTitles(items) {
  const titles = new Map;
  for (const raw of items) {
    if (!isRecord(raw))
      continue;
    const sessionId = asTrimmedString(raw.id);
    if (!sessionId)
      continue;
    const title = asTrimmedString(raw.title);
    if (!title)
      continue;
    if (!titles.has(sessionId))
      titles.set(sessionId, title);
  }
  return titles;
}
async function readOpenChamberSessionSync(options = {}) {
  const settingsPath = options.settingsPath ?? openChamberSettingsPath();
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  let settingsText = null;
  try {
    settingsText = await readFile5(settingsPath, "utf8");
  } catch {
    settingsText = null;
  }
  const port = settingsText ? parseOpenChamberDesktopPort(settingsText) : null;
  if (port === null) {
    throw new Error("OpenChamber desktop port is not available in settings.json.");
  }
  const dataDir = options.dataDir ?? dirname(settingsPath);
  const config = parseSyncSettingsRecord(settingsText, dataDir);
  const [{ items, complete }, projectRows] = await Promise.all([
    fetchAllSessionItems(port, fetchImpl, timeoutMs),
    fetchJson2(fetchImpl, `http://127.0.0.1:${port}/api/project`, timeoutMs).catch(() => null)
  ]);
  const projects = parseOpenCodeProjects(projectRows);
  const rows = collectSessionRows(items, projects, config);
  const workSessions = mapWorkSessions(rows, config);
  const sidebar = mapSidebarTrackedSessions(rows, workSessions);
  return {
    sessions: workSessions,
    sidebarSessions: sidebar.sessions,
    latestSidebarCreatedAt: sidebar.latestCreatedAt,
    titles: mapOpenChamberSessionTitles(items),
    existingSessionIds: mapOpenChamberSessionIds(items),
    complete
  };
}

// src/service/titles.ts
function createOpenChamberSessionRenamer(options = {}) {
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  return async ({ sessionId, directory, title }) => {
    const port = await readOpenChamberLocalPort(options.settingsPath ?? openChamberSettingsPath());
    if (port === null) {
      throw new Error("OpenChamber desktop port is not available in settings.json.");
    }
    const headers = { "content-type": "application/json" };
    if (directory)
      headers["x-opencode-directory"] = encodeURIComponent(directory);
    const url = `http://127.0.0.1:${port}/api/session/${encodeURIComponent(sessionId)}`;
    let response;
    try {
      response = await fetchImpl(url, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ title }),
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
var UNLINKED_SESSION_RECONCILE_EVENTS = new Set(["turn-started", "turn-finished", "turn-failed"]);
function mergeSessionsForSync(sessionSync, sidebarSince) {
  const merged = [...sessionSync.sessions];
  const seen = new Set(merged.map((session) => session.sessionId));
  for (const session of sessionSync.sidebarSessions ?? []) {
    if (seen.has(session.sessionId))
      continue;
    if (typeof session.createdAt !== "number" || session.createdAt < sidebarSince)
      continue;
    seen.add(session.sessionId);
    merged.push(session);
  }
  return merged;
}
function describeError2(error) {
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
  readModels;
  markSessionWorkDone;
  readSessionSync;
  renameSessionTitle;
  attachmentStore;
  startAttachments;
  modelCatalogCache = null;
  modelCatalogInflight = null;
  modelCatalogFailureAt = null;
  modelCatalogTtlMs = 60000;
  modelCatalogFailureCooldownMs = 20000;
  markedSessions = new Set;
  workMarkedSessions = new Set;
  pendingTitleRenames = new Map;
  lastSessionSyncError = null;
  eventReconcileScheduled = false;
  eventReconcilePending = false;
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
    this.readModels = options.readModels ?? readOpenChamberModelCatalog;
    this.markSessionWorkDone = options.markSessionWorkDone ?? createOpenChamberWorkMarker();
    this.renameSessionTitle = options.renameSessionTitle ?? createOpenChamberSessionRenamer();
    if (options.readSessionSync) {
      this.readSessionSync = options.readSessionSync;
    } else if (options.readSessions) {
      const readSessions = options.readSessions;
      this.readSessionSync = async () => {
        const sessions = await readSessions();
        return {
          sessions,
          titles: new Map(sessions.map((session) => [session.sessionId, session.title])),
          existingSessionIds: new Set(sessions.map((session) => session.sessionId)),
          complete: true
        };
      };
    } else {
      this.readSessionSync = readOpenChamberSessionSync;
    }
    this.attachmentStore = options.attachmentStore ?? new AttachmentStore(options.store.dataDir);
    this.startAttachments = options.startAttachments ?? createOpenChamberAttachmentSessionStarter();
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
  getModels() {
    const now = this.now();
    const cached = this.modelCatalogCache;
    if (cached && now - cached.fetchedAt < this.modelCatalogTtlMs) {
      return Promise.resolve(cached.value);
    }
    if (this.modelCatalogFailureAt !== null && now - this.modelCatalogFailureAt < this.modelCatalogFailureCooldownMs) {
      return Promise.resolve(cached?.value ?? EMPTY_MODEL_CATALOG);
    }
    if (this.modelCatalogInflight)
      return this.modelCatalogInflight;
    this.modelCatalogInflight = (async () => {
      try {
        const value = await this.readModels();
        this.modelCatalogFailureAt = null;
        this.modelCatalogCache = { value, fetchedAt: this.now() };
        return value;
      } catch {
        this.modelCatalogFailureAt = this.now();
        return this.modelCatalogCache?.value ?? EMPTY_MODEL_CATALOG;
      } finally {
        this.modelCatalogInflight = null;
      }
    })();
    return this.modelCatalogInflight;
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
    const pending = { entry: null };
    try {
      const card = await this.mutate((draft) => {
        const existing = draft.cards.find((entry) => entry.id === cardId);
        const previousTitle = existing?.title ?? "";
        const result = applyCardPatch(draft, cardId, patch, expectedRevision, this.now());
        if (result.changed && result.card.title !== previousTitle && result.card.linkedSessionId) {
          pending.entry = this.rememberTitleRename(result.card, result.card.title);
        }
        return { changed: result.changed, value: structuredClone(result.card) };
      });
      if (pending.entry)
        this.enqueueTitleRename(pending.entry.sessionId);
      return { card };
    } catch (error) {
      if (pending.entry)
        this.forgetTitleRename(pending.entry);
      throw error;
    }
  }
  async addAttachment(cardId, input) {
    const filename = cleanAttachmentFilename(input.filename);
    const mimeType = cleanAttachmentMimeType(input.mimeType);
    const bytes = input.bytes;
    if (bytes.byteLength === 0) {
      throw new KanbanError("VALIDATION", "Attachment is empty.", 400);
    }
    if (bytes.byteLength > ATTACHMENT_MAX_BYTES) {
      throw new KanbanError("ATTACHMENT_TOO_LARGE", `Attachments can be at most ${ATTACHMENT_MAX_BYTES / (1024 * 1024)} MB each.`, 413);
    }
    const expectedRevision = input.expectedRevision === undefined ? undefined : readExpectedRevision({ expectedRevision: input.expectedRevision });
    const existingCard = this.store.getState().cards.find((card) => card.id === cardId);
    if (!existingCard)
      throw new KanbanError("NOT_FOUND", "That card no longer exists.", 404);
    if (existingCard.column !== "draft") {
      throw new KanbanError("CARD_LOCKED", "Attachments are locked. Move the card back to Draft to edit them.", 409);
    }
    const id = `att_${randomUUID()}`;
    await this.attachmentStore.write(id, bytes);
    try {
      const outcome = await this.mutate((draft) => {
        const result = addCardAttachment(draft, cardId, { id, filename, mimeType, size: bytes.byteLength }, expectedRevision, this.now());
        return {
          changed: result.changed,
          value: { card: structuredClone(result.card), attachment: result.attachment }
        };
      });
      return outcome;
    } catch (error) {
      await this.attachmentStore.remove(id).catch((removeError) => {
        this.log(`Could not remove unused attachment ${id}: ${logError(removeError)}`);
      });
      throw error;
    }
  }
  async removeAttachment(cardId, attachmentId, input) {
    const body = input === undefined || input === null ? {} : requireRecord(input, "attachment delete request");
    assertKeys(body, ["expectedRevision"], "attachment delete request");
    const expectedRevision = Object.prototype.hasOwnProperty.call(body, "expectedRevision") ? readExpectedRevision(body) : undefined;
    const outcome = await this.mutate((draft) => {
      const result = removeCardAttachment(draft, cardId, attachmentId, expectedRevision, this.now());
      return {
        changed: result.changed,
        value: { card: structuredClone(result.card), removed: result.removed }
      };
    });
    try {
      await this.attachmentStore.remove(outcome.removed.id);
    } catch (error) {
      this.log(`Could not remove attachment file ${outcome.removed.id}: ${logError(error)}`);
    }
    return { card: outcome.card, removedId: outcome.removed.id };
  }
  findAttachment(attachmentId) {
    for (const card of this.store.getState().cards) {
      const attachment = card.attachments?.find((entry) => entry.id === attachmentId);
      if (attachment)
        return { ...attachment };
    }
    return null;
  }
  async readAttachmentContent(attachmentId) {
    const attachment = this.findAttachment(attachmentId);
    if (!attachment)
      throw new KanbanError("NOT_FOUND", "That attachment no longer exists.", 404);
    try {
      const bytes = await this.attachmentStore.read(attachmentId);
      return { attachment, bytes };
    } catch (error) {
      this.log(`Could not read attachment file ${attachmentId}: ${logError(error)}`);
      throw new KanbanError("ATTACHMENT_MISSING", `Attachment "${attachment.filename}" could not be read from the Kanban data folder.`, 404);
    }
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
    const removed = await this.mutate((draft) => {
      const result = deleteCard(draft, cardId, expectedRevision);
      return { changed: result.changed, value: structuredClone(result.card) };
    });
    await this.cleanupRemovedCards([removed], `deleted card ${cardId}`);
    return { deletedId: cardId };
  }
  async cleanupRemovedCards(cards, context) {
    if (cards.length === 0)
      return;
    for (const card of cards) {
      if (!card.linkedSessionId)
        continue;
      const pending = this.pendingTitleRenames.get(card.linkedSessionId);
      if (pending && pending.cardId === card.id)
        this.pendingTitleRenames.delete(card.linkedSessionId);
    }
    const attachments = new Map;
    for (const card of cards) {
      for (const attachment of card.attachments ?? []) {
        if (!attachments.has(attachment.id))
          attachments.set(attachment.id, attachment);
      }
    }
    if (attachments.size === 0)
      return;
    await mapWithConcurrency([...attachments.values()], 4, async (attachment) => {
      try {
        await this.attachmentStore.remove(attachment.id);
      } catch (error) {
        this.log(`Could not remove attachment file ${attachment.id} for ${context}: ${logError(error)}`);
      }
    });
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
      let result;
      if (start.attachments.length > 0) {
        const files = [];
        for (const attachment of start.attachments) {
          let data;
          try {
            data = await this.attachmentStore.read(attachment.id);
          } catch {
            throw new Error(`Attachment "${attachment.filename}" could not be read from the Kanban data folder.`);
          }
          files.push({ filename: attachment.filename, mimeType: attachment.mimeType, data });
        }
        result = await this.startAttachments(start, files);
      } else {
        result = await this.host.sessions.start(hostStartInput(start));
      }
      const sessionId = typeof result?.sessionId === "string" ? result.sessionId.trim() : "";
      if (!sessionId)
        throw new Error("OpenChamber returned no session ID.");
      const directory = typeof result.directory === "string" && result.directory.length > 0 ? result.directory : null;
      started = { sessionId, directory };
    } catch (error) {
      const message = describeError2(error);
      try {
        await this.mutate((draft) => {
          const result = finishStartFailure(draft, start.cardId, start.attemptId, message, this.now());
          return { changed: result.changed, value: result.changed };
        });
      } catch (storeError) {
        this.log(`Could not record the failed start for ${start.cardId}: ${logError(storeError)}`);
      }
      this.resumePendingEventReconcile();
      return;
    }
    const pending = { entry: null };
    try {
      await this.mutate((draft) => {
        const result = finishStartSuccess(draft, start.cardId, start.attemptId, started, this.now());
        if (!result.changed) {
          this.log(`Session ${started.sessionId} started for ${start.cardId}, but the card or attempt no longer exists; the card was not linked.`);
        } else if (result.card && result.card.linkedSessionId && result.card.title !== start.title) {
          pending.entry = this.rememberTitleRename(result.card, result.card.title);
        }
        return { changed: result.changed, value: result.changed };
      });
      if (pending.entry)
        this.enqueueTitleRename(pending.entry.sessionId);
    } catch (error) {
      if (pending.entry)
        this.forgetTitleRename(pending.entry);
      this.log(`Session ${started.sessionId} started for ${start.cardId}, but linking it failed: ${logError(error)}`);
    }
    this.resumePendingEventReconcile();
  }
  async handleSessionEvent(event) {
    if (event.type === "session-deleted") {
      const outcome = await this.store.mutate((draft) => {
        const before = new Map(draft.cards.map((card) => [card.id, structuredClone(card)]));
        const applied = applySessionDeleted(draft, event.sessionId);
        const removed = applied.removedIds.map((id) => before.get(id)).filter((card) => Boolean(card));
        return { changed: applied.changed, value: { cardIds: applied.removedIds, removed } };
      });
      if (outcome.changed) {
        await this.cleanupRemovedCards(outcome.value.removed, `deleted session ${event.sessionId}`);
        this.schedulePublish();
      }
      return { changed: outcome.changed, cardIds: outcome.value.cardIds };
    }
    const result = await this.store.mutate((draft) => {
      const applied = applySessionEvent(draft, event, this.now());
      return { changed: applied.changed, value: applied.cardIds };
    });
    if (result.changed)
      this.schedulePublish();
    if (UNLINKED_SESSION_RECONCILE_EVENTS.has(event.type) && !this.store.getState().cards.some((card) => card.linkedSessionId === event.sessionId)) {
      this.scheduleEventReconcile();
    }
    return { changed: result.changed, cardIds: result.value };
  }
  hasStartingCard() {
    return this.store.getState().cards.some((card) => card.startAttempt?.state === "starting");
  }
  scheduleEventReconcile() {
    if (this.eventReconcileScheduled)
      return;
    if (this.hasStartingCard()) {
      this.eventReconcilePending = true;
      return;
    }
    this.eventReconcileScheduled = true;
    let task;
    task = this.reconcile().then(() => {
      return;
    }, (error) => {
      this.log(`Event-triggered reconciliation failed: ${logError(error)}`);
    }).finally(() => {
      this.eventReconcileScheduled = false;
      this.background.delete(task);
      if (this.eventReconcilePending) {
        this.eventReconcilePending = false;
        this.scheduleEventReconcile();
      }
    });
    this.background.add(task);
  }
  resumePendingEventReconcile() {
    if (!this.eventReconcilePending)
      return;
    this.eventReconcilePending = false;
    this.scheduleEventReconcile();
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
    const changedIds = new Set;
    const syncStartedAt = this.now();
    let sessionSync = null;
    try {
      sessionSync = await this.readSessionSync();
      this.lastSessionSyncError = null;
    } catch (error) {
      const message = describeError2(error);
      if (message !== this.lastSessionSyncError) {
        this.log(`Could not sync OpenChamber sessions: ${message}`);
        this.lastSessionSyncError = message;
      }
    }
    if (sessionSync !== null) {
      const { titles, existingSessionIds, complete } = sessionSync;
      const knownSessionIds = complete ? existingSessionIds : undefined;
      const now = this.now();
      const retryRenameSessions = new Set;
      const initialSidebarSince = typeof sessionSync.latestSidebarCreatedAt === "number" ? sessionSync.latestSidebarCreatedAt : syncStartedAt;
      const syncOutcome = await this.store.mutate((draft) => {
        const before = new Map(draft.cards.map((card) => [card.id, structuredClone(card)]));
        let baselineChanged = false;
        if (typeof draft.sidebarSyncSince !== "number") {
          draft.sidebarSyncSince = initialSidebarSince;
          baselineChanged = true;
        }
        const sessions = mergeSessionsForSync(sessionSync, draft.sidebarSyncSince);
        const applied = applySessionSync(draft, sessions, {
          now,
          newId: () => this.newId(),
          existingSessionIds: knownSessionIds,
          syncStartedAt
        });
        const removedCards = applied.removedIds.map((id) => before.get(id)).filter((card) => Boolean(card));
        const titlesForCards = new Map;
        for (const [sessionId, title] of titles) {
          const pending = this.pendingTitleRenames.get(sessionId);
          if (pending) {
            if (sessionCardTitle(title) === pending.title) {
              this.forgetTitleRename(pending);
            } else {
              retryRenameSessions.add(sessionId);
              continue;
            }
          }
          titlesForCards.set(sessionId, title);
        }
        for (const sessionId of this.pendingTitleRenames.keys()) {
          if (!titles.has(sessionId))
            retryRenameSessions.add(sessionId);
        }
        const titleApplied = applySessionTitleSync(draft, titlesForCards, now);
        return {
          changed: applied.changed || titleApplied.changed || baselineChanged,
          value: { applied, titleApplied, removedCards, sessions }
        };
      });
      for (const id of syncOutcome.value.applied.changedIds)
        changedIds.add(id);
      for (const id of syncOutcome.value.titleApplied.cardIds)
        changedIds.add(id);
      await this.cleanupRemovedCards(syncOutcome.value.removedCards, "a card removed from the board");
      for (const sessionId of retryRenameSessions)
        this.enqueueTitleRename(sessionId);
      for (const session of syncOutcome.value.sessions) {
        const sessionId = session.sessionId.trim();
        if (!sessionId)
          continue;
        if (session.workState === "done")
          this.workMarkedSessions.add(sessionId);
        else
          this.workMarkedSessions.delete(sessionId);
      }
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
        return { ...candidate, error: describeError2(error) };
      }
    });
    const successful = checks.filter((check) => check.status !== undefined);
    if (successful.length > 0) {
      const outcome = await this.store.mutate((draft) => {
        const applied = applyReconcileResults(draft, successful.map((check) => ({ cardId: check.cardId, sessionId: check.sessionId, status: check.status })), this.now());
        return { changed: applied.changed, value: applied.cardIds };
      });
      for (const id of outcome.value)
        changedIds.add(id);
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
    const changedIdList = [...changedIds];
    return {
      ok: true,
      checked: candidates.length,
      changed: changedIdList.length,
      changedIds: changedIdList,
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
        this.log(`Could not notify open panels: ${describeError2(error)}`);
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
          this.log(`Could not set the sidebar mark for ${sessionId}: ${describeError2(error)}`);
        }
      } else {
        try {
          await this.host.setMark({ sessionId }, null);
          this.markedSessions.delete(sessionId);
        } catch (error) {
          this.log(`Could not clear the sidebar mark for ${sessionId}: ${describeError2(error)}`);
        }
      }
    }
  }
  rememberTitleRename(card, title) {
    if (!card.linkedSessionId || !title)
      return null;
    const existing = this.pendingTitleRenames.get(card.linkedSessionId);
    if (existing && existing.cardId === card.id && existing.title === title)
      return existing;
    const pending = {
      cardId: card.id,
      sessionId: card.linkedSessionId,
      directory: card.linkedDirectory,
      title
    };
    this.pendingTitleRenames.set(pending.sessionId, pending);
    return pending;
  }
  forgetTitleRename(pending) {
    if (this.pendingTitleRenames.get(pending.sessionId) === pending) {
      this.pendingTitleRenames.delete(pending.sessionId);
    }
  }
  enqueueTitleRename(sessionId) {
    this.enqueueEffect(() => this.pushPendingTitleRename(sessionId));
  }
  async pushPendingTitleRename(sessionId) {
    const pending = this.pendingTitleRenames.get(sessionId);
    if (!pending)
      return;
    const card = this.store.getState().cards.find((entry) => entry.id === pending.cardId);
    if (!card || card.linkedSessionId !== sessionId || card.title !== pending.title) {
      this.forgetTitleRename(pending);
      return;
    }
    try {
      await this.renameSessionTitle({
        sessionId,
        directory: pending.directory ?? card.linkedDirectory,
        title: pending.title
      });
      this.forgetTitleRename(pending);
    } catch (error) {
      const message = describeError2(error);
      if (/\bHTTP (400|404)\b/.test(message))
        this.forgetTitleRename(pending);
      this.log(`Could not rename OpenChamber session ${sessionId}: ${message}`);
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
      this.log(`Could not mark session ${sessionId} as done in OpenChamber: ${describeError2(error)}`);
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

// src/service/dictation.ts
import { randomUUID as randomUUID2 } from "node:crypto";
var DICTATION_FORMAT = "audio/pcm;rate=16000;bits=16";
var DICTATION_CHUNK_BYTES = 6400;
function dictationStartOptions(settings) {
  const common = {};
  if (settings.language)
    common.language = settings.language;
  if (settings.correctTranscript)
    common.correct = true;
  if (settings.provider === "opencode") {
    const opencode = { model: settings.opencodeModel ?? "" };
    if (settings.prompt)
      opencode.prompt = settings.prompt;
    return { provider: "opencode", ...common, opencode };
  }
  if (settings.provider === "openai-compatible") {
    const openaiCompatible = {
      baseUrl: settings.serverUrl ?? "",
      model: settings.serverModel ?? ""
    };
    if (settings.endpointPath)
      openaiCompatible.endpointPath = settings.endpointPath;
    if (settings.keyProvider)
      openaiCompatible.keyProvider = settings.keyProvider;
    if (settings.prompt)
      openaiCompatible.prompt = settings.prompt;
    return { provider: "openai-compatible", ...common, openaiCompatible };
  }
  const local = { provider: "local", ...common };
  if (settings.localModel)
    local.localModel = settings.localModel;
  if (settings.vocabulary)
    local.localVocabulary = settings.vocabulary;
  return local;
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
function mapOpenChamberDictationError(message) {
  const detail = typeof message.error === "string" && message.error.trim() ? message.error.trim() : "OpenChamber dictation failed.";
  const reason = typeof message.reasonCode === "string" ? message.reasonCode : "";
  switch (reason) {
    case "model_download_in_progress":
      return new KanbanError("DICTATION_MODEL_DOWNLOADING", "OpenChamber's local dictation model is still downloading. Wait for it to finish in Settings → Voice, then try again.", 503);
    case "stt_not_configured":
      return new KanbanError("DICTATION_NOT_CONFIGURED", "Dictation is not configured in OpenChamber. Choose a dictation provider in Settings → Voice, then try again.", 409);
    case "model_download_failed":
    case "model_corrupt":
    case "stt_unavailable":
      return new KanbanError("DICTATION_UNAVAILABLE", detail, 503);
    case "stream_released":
      return new KanbanError("DICTATION_FAILED", "The dictation session expired. Try again.", 502);
    default:
      return new KanbanError("DICTATION_FAILED", detail, 502);
  }
}
function defaultWebSocket(url) {
  const Ctor = globalThis.WebSocket;
  if (typeof Ctor !== "function") {
    throw new Error("WebSocket is not available in this runtime.");
  }
  return new Ctor(url);
}
function transcribeOverSocket(ws, dictationId, pcm16, settings, options) {
  const startTimeoutMs = options.startTimeoutMs ?? 30000;
  const finalTimeoutMs = options.finalTimeoutMs ?? 120000;
  return new Promise((resolve, reject) => {
    let settled = false;
    let startRequested = false;
    let startTimer = null;
    let finalTimer = null;
    const bytes = Buffer.from(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
    const chunks = [];
    for (let offset = 0;offset < bytes.length; offset += DICTATION_CHUNK_BYTES) {
      chunks.push(bytes.subarray(offset, offset + DICTATION_CHUNK_BYTES).toString("base64"));
    }
    const clearTimers = () => {
      if (startTimer) {
        clearTimeout(startTimer);
        startTimer = null;
      }
      if (finalTimer) {
        clearTimeout(finalTimer);
        finalTimer = null;
      }
    };
    const finish = (callback) => {
      if (settled)
        return;
      settled = true;
      clearTimers();
      callback();
    };
    const fail = (error) => finish(() => reject(error));
    const succeed = (text) => finish(() => resolve({ text: text.trim() }));
    const resetFinalTimer = (ms) => {
      if (finalTimer)
        clearTimeout(finalTimer);
      finalTimer = setTimeout(() => {
        fail(new KanbanError("DICTATION_TIMEOUT", "OpenChamber took too long to transcribe the dictation.", 504));
      }, Math.max(1000, ms));
    };
    const sendChunks = () => {
      if (settled)
        return;
      resetFinalTimer(finalTimeoutMs);
      try {
        for (let seq = 0;seq < chunks.length; seq += 1) {
          ws.send(JSON.stringify({ type: "chunk", dictationId, seq, audio: chunks[seq] }));
        }
        ws.send(JSON.stringify({ type: "finish", dictationId, finalSeq: chunks.length - 1 }));
      } catch (error) {
        fail(new KanbanError("DICTATION_FAILED", `Could not send audio to OpenChamber: ${messageOf(error)}`, 502));
      }
    };
    ws.addEventListener("message", (event) => {
      if (settled)
        return;
      let message;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        return;
      }
      if (!message || typeof message !== "object")
        return;
      const record = message;
      if (record.type === "ready") {
        if (startRequested)
          return;
        startRequested = true;
        startTimer = setTimeout(() => {
          fail(new KanbanError("DICTATION_TIMEOUT", "OpenChamber's dictation service did not respond. Check that dictation is set up in OpenChamber Settings → Voice.", 504));
        }, startTimeoutMs);
        try {
          ws.send(JSON.stringify({
            type: "start",
            dictationId,
            format: DICTATION_FORMAT,
            options: dictationStartOptions(settings)
          }));
        } catch (error) {
          fail(new KanbanError("DICTATION_FAILED", `Could not start dictation in OpenChamber: ${messageOf(error)}`, 502));
        }
        return;
      }
      if (record.dictationId !== dictationId)
        return;
      if (record.type === "ack") {
        if (startTimer) {
          clearTimeout(startTimer);
          startTimer = null;
        }
        if (finalTimer === null)
          sendChunks();
        return;
      }
      if (record.type === "finish_accepted") {
        if (typeof record.timeoutMs === "number" && Number.isFinite(record.timeoutMs)) {
          resetFinalTimer(record.timeoutMs + 5000);
        }
        return;
      }
      if (record.type === "final") {
        succeed(typeof record.text === "string" ? record.text : "");
        return;
      }
      if (record.type === "error") {
        fail(mapOpenChamberDictationError(record));
      }
    });
    ws.addEventListener("error", () => {
      fail(new KanbanError("DICTATION_UNAVAILABLE", "Couldn't reach OpenChamber's dictation service. Make sure OpenChamber is running and dictation is enabled in Settings → Voice.", 503));
    });
    ws.addEventListener("close", () => {
      fail(new KanbanError("DICTATION_FAILED", "OpenChamber closed the dictation connection before returning text.", 502));
    });
  });
}
function createOpenChamberDictationTranscriber(options = {}) {
  return async (pcm16) => {
    if (pcm16.byteLength === 0) {
      throw new KanbanError("VALIDATION", "Dictation audio is empty.", 400);
    }
    if (pcm16.byteLength % 2 !== 0) {
      throw new KanbanError("VALIDATION", "Dictation audio must be 16-bit PCM.", 400);
    }
    const settingsPath = options.settingsPath ?? openChamberSettingsPath();
    const settings = await readOpenChamberDictationSettings(settingsPath);
    if (!settings.enabled) {
      throw new KanbanError("DICTATION_DISABLED", "Dictation is turned off in OpenChamber's Voice settings.", 409);
    }
    const port = await readOpenChamberLocalPort(settingsPath);
    if (port === null) {
      throw new KanbanError("DICTATION_UNAVAILABLE", "OpenChamber's local desktop port is not available. Make sure OpenChamber is running.", 503);
    }
    const create = options.createWebSocket ?? defaultWebSocket;
    let ws;
    try {
      ws = create(`ws://127.0.0.1:${port}/api/dictation/ws`);
    } catch (error) {
      throw new KanbanError("DICTATION_UNAVAILABLE", `Couldn't connect to OpenChamber's dictation service: ${messageOf(error)}`, 503);
    }
    const dictationId = `dic_${randomUUID2().replace(/-/g, "")}`;
    try {
      return await transcribeOverSocket(ws, dictationId, pcm16, settings, options);
    } finally {
      try {
        ws.close(1000, "done");
      } catch {}
    }
  };
}

// src/service/projects.ts
import { readFile as readFile6 } from "node:fs/promises";
var PROJECT_PATH_MAX = 4096;
function normalizeProjectPath(value) {
  return value.trim().replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}
function fallbackProjectId(directory) {
  const normalized = directory.trim().replace(/\\/g, "/").replace(/\/+$/, "");
  return `path_${Buffer.from(normalized, "utf8").toString("base64url")}`;
}
function fallbackProjectLabel(directory) {
  const parts = directory.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] ?? directory;
}
async function addOpenChamberProject(requestedPath, options = {}) {
  const path = requestedPath.trim();
  if (!path)
    throw new Error("Enter a project folder path.");
  if (path.length > PROJECT_PATH_MAX)
    throw new Error("The project folder path is too long.");
  const settingsPath = options.settingsPath ?? openChamberSettingsPath();
  const fetchImpl = options.fetch ?? fetch;
  const timeoutMs = options.timeoutMs ?? 5000;
  let settingsText = null;
  try {
    settingsText = await readFile6(settingsPath, "utf8");
  } catch {
    settingsText = null;
  }
  const port = settingsText ? parseOpenChamberDesktopPort(settingsText) : null;
  if (port === null) {
    throw new Error("OpenChamber desktop port is not available in settings.json.");
  }
  let response;
  try {
    response = await fetchImpl(`http://127.0.0.1:${port}/api/openchamber/directory`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ path }),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (error) {
    throw new Error(`OpenChamber's local API is unreachable: ${error instanceof Error ? error.message : String(error)}`);
  }
  const text = await response.text().catch(() => "");
  let payload = null;
  try {
    payload = text ? JSON.parse(text) : null;
  } catch {
    payload = null;
  }
  if (!response.ok) {
    const detail = isRecord(payload) && typeof payload.error === "string" ? payload.error.trim() : "";
    throw new Error(detail || `OpenChamber answered HTTP ${response.status}${text.trim() ? `: ${text.trim().slice(0, 200)}` : ""}`);
  }
  const resolvedPath = isRecord(payload) && typeof payload.path === "string" && payload.path.trim() ? payload.path.trim() : path;
  const settings = isRecord(payload) && isRecord(payload.settings) ? payload.settings : null;
  const projectRows = settings && Array.isArray(settings.projects) ? settings.projects : [];
  const wantedPath = normalizeProjectPath(resolvedPath);
  const row = projectRows.find((entry) => isRecord(entry) && typeof entry.path === "string" && normalizeProjectPath(entry.path) === wantedPath);
  const rowId = isRecord(row) && typeof row.id === "string" ? row.id.trim() : "";
  const rowLabel = isRecord(row) && typeof row.label === "string" ? row.label.trim() : "";
  const project = {
    id: rowId || fallbackProjectId(resolvedPath),
    label: rowLabel || fallbackProjectLabel(resolvedPath),
    directory: resolvedPath
  };
  return { path: resolvedPath, project };
}

// src/service/project-picker.ts
import { spawn } from "node:child_process";
import { randomUUID as randomUUID3 } from "node:crypto";
import { existsSync } from "node:fs";
import { join as join5 } from "node:path";
var DEFAULT_POLL_WAIT_MS = 1e4;
var FINISHED_JOB_TTL_MS = 10 * 60 * 1000;
var PICKER_TITLE = "Select project folder";
var WINDOWS_PICKER_CSHARP = String.raw`
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;

public static class KanbanFolderPicker {
  private const uint FOS_PICKFOLDERS = 0x00000020;
  private const uint FOS_FORCEFILESYSTEM = 0x00000040;
  private const uint FOS_PATHMUSTEXIST = 0x00000800;
  private const uint FOS_NOCHANGEDIR = 0x00000008;
  private const uint SIGDN_FILESYSPATH = 0x80058000;
  private const int ERROR_CANCELLED = unchecked((int)0x800704C7);

  [ComImport, Guid("42f85136-db7e-439c-85f1-e4075d135fc8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IFileDialog {
    [PreserveSig] int Show(IntPtr parent);
    void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
    void SetFileTypeIndex(uint iFileType);
    void GetFileTypeIndex(out uint piFileType);
    void Advise(IntPtr pfde, out uint pdwCookie);
    void Unadvise(uint dwCookie);
    void SetOptions(uint fos);
    void GetOptions(out uint pfos);
    void SetDefaultFolder(IShellItem psi);
    void SetFolder(IShellItem psi);
    void GetFolder(out IShellItem ppsi);
    void GetCurrentSelection(out IShellItem ppsi);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
    void GetResult(out IShellItem ppsi);
    void AddPlace(IShellItem psi, int fdap);
    void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);
    void Close(int hr);
    void SetClientGuid(ref Guid guid);
    void ClearClientData();
    void SetFilter(IntPtr pFilter);
  }

  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  private interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem ppsi);
    void GetDisplayName(uint sigdnName, out IntPtr ppszName);
    void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);
    void Compare(IShellItem psi, uint hint, out int piOrder);
  }

  [DllImport("user32.dll")]
  private static extern IntPtr GetForegroundWindow();

  public static string Pick(string title) {
    IntPtr owner = GetForegroundWindow();
    try {
      foreach (Process process in Process.GetProcessesByName("OpenChamber")) {
        if (process.MainWindowHandle != IntPtr.Zero) {
          owner = process.MainWindowHandle;
          break;
        }
      }
    } catch {
      // Fall back to the foreground window below.
    }
    return PickWithOwner(title, owner);
  }

  public static string PickWithOwner(string title, IntPtr owner) {
    IFileDialog dialog = null;
    IShellItem item = null;
    try {
      Type type = Type.GetTypeFromCLSID(new Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7"));
      dialog = (IFileDialog)Activator.CreateInstance(type);
      uint options;
      dialog.GetOptions(out options);
      dialog.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST | FOS_NOCHANGEDIR);
      if (!string.IsNullOrEmpty(title)) dialog.SetTitle(title);
      int hr = dialog.Show(owner);
      if (hr == ERROR_CANCELLED) return null;
      if (hr != 0) Marshal.ThrowExceptionForHR(hr);
      dialog.GetResult(out item);
      IntPtr pszPath;
      item.GetDisplayName(SIGDN_FILESYSPATH, out pszPath);
      try {
        return Marshal.PtrToStringUni(pszPath);
      } finally {
        if (pszPath != IntPtr.Zero) Marshal.FreeCoTaskMem(pszPath);
      }
    } finally {
      if (item != null) Marshal.ReleaseComObject(item);
      if (dialog != null) Marshal.ReleaseComObject(dialog);
    }
  }
}
`;
var WINDOWS_PICKER_SCRIPT = `$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$title = '${PICKER_TITLE}'
$source = @'
${WINDOWS_PICKER_CSHARP}
'@
$picked = $null
try {
  Add-Type -TypeDefinition $source -Language CSharp
  $picked = [KanbanFolderPicker]::Pick($title)
} catch {
  try {
    Add-Type -AssemblyName System.Windows.Forms
    $fallback = New-Object System.Windows.Forms.FolderBrowserDialog
    $fallback.Description = $title
    $fallback.ShowNewFolderButton = $true
    if ($fallback.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { $picked = $fallback.SelectedPath }
  } catch {
    $message = $_.Exception.Message -replace '[\\r\\n]+', ' '
    [Console]::Error.WriteLine($message)
    exit 1
  }
}
if ($null -eq $picked -or $picked.Trim().Length -eq 0) {
  [Console]::Out.WriteLine('CANCELLED')
  exit 0
}
[Console]::Out.WriteLine('PICKED:' + [Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($picked)))
exit 0
`;

class ProjectPickerManager {
  pickFolder;
  pollWaitMs;
  jobs = new Map;
  activeId = null;
  closed = false;
  constructor(options = {}) {
    this.pickFolder = options.pickFolder ?? pickNativeFolder;
    this.pollWaitMs = options.pollWaitMs ?? DEFAULT_POLL_WAIT_MS;
  }
  start() {
    if (this.closed) {
      throw new KanbanError("SERVICE_SHUTTING_DOWN", "The Kanban service is shutting down.", 503);
    }
    if (this.activeId) {
      const active = this.jobs.get(this.activeId);
      if (active && active.status === "pending") {
        throw new KanbanError("PICKER_IN_FLIGHT", "A folder picker is already open. Finish or cancel it first.", 409);
      }
      this.activeId = null;
    }
    this.prune();
    const job = {
      id: `pick_${randomUUID3()}`,
      status: "pending",
      createdAt: Date.now(),
      controller: new AbortController,
      waiters: new Set
    };
    this.jobs.set(job.id, job);
    this.activeId = job.id;
    const settle = (next) => {
      if (job.status !== "pending")
        return;
      job.status = next.status;
      if (next.status === "picked")
        job.path = next.path;
      if (next.status === "failed")
        job.error = next.error;
      job.finishedAt = Date.now();
      if (this.activeId === job.id)
        this.activeId = null;
      const waiters = [...job.waiters];
      job.waiters.clear();
      for (const wake of waiters)
        wake();
    };
    this.pickFolder({ signal: job.controller.signal }).then((result) => {
      if (result.status === "cancelled") {
        settle({ status: "cancelled" });
        return;
      }
      const path = result.path.trim();
      if (path)
        settle({ status: "picked", path });
      else
        settle({ status: "failed", error: "The folder picker didn't return a folder." });
    }, (error) => {
      if (job.controller.signal.aborted || this.closed) {
        settle({ status: "cancelled" });
        return;
      }
      settle({ status: "failed", error: pickerErrorMessage(error) });
    });
    return { pickId: job.id };
  }
  async poll(pickId) {
    const job = this.jobs.get(pickId);
    if (!job)
      throw new KanbanError("NOT_FOUND", "Folder picker session not found.", 404);
    if (job.status === "pending") {
      await new Promise((resolve) => {
        let settled = false;
        let timer;
        const wake = () => {
          if (settled)
            return;
          settled = true;
          if (timer !== undefined)
            clearTimeout(timer);
          job.waiters.delete(wake);
          resolve();
        };
        timer = setTimeout(wake, this.pollWaitMs);
        job.waiters.add(wake);
      });
    }
    if (job.status === "pending")
      return { status: "pending" };
    this.jobs.delete(pickId);
    if (job.status === "failed") {
      throw new KanbanError("PROJECT_PICK_FAILED", job.error || "Couldn't open the folder picker.", 502);
    }
    if (job.status === "picked")
      return { status: "picked", path: job.path ?? "" };
    return { status: "cancelled" };
  }
  shutdown() {
    this.closed = true;
    const jobs = [...this.jobs.values()];
    this.jobs.clear();
    this.activeId = null;
    for (const job of jobs) {
      if (job.status === "pending") {
        job.status = "cancelled";
        job.finishedAt = Date.now();
        job.controller.abort();
      }
      const waiters = [...job.waiters];
      job.waiters.clear();
      for (const wake of waiters)
        wake();
    }
  }
  prune() {
    const cutoff = Date.now() - FINISHED_JOB_TTL_MS;
    for (const [id, job] of this.jobs) {
      if (job.status !== "pending" && (job.finishedAt ?? job.createdAt) < cutoff) {
        this.jobs.delete(id);
      }
    }
  }
}
function pickerErrorMessage(error) {
  const message = (error instanceof Error ? error.message : String(error ?? "")).trim();
  if (!message)
    return "Couldn't open the folder picker.";
  return message.length > 300 ? `${message.slice(0, 297)}...` : message;
}
function abortedError() {
  const error = new Error("Folder picker cancelled.");
  error.name = "AbortError";
  return error;
}
function cleanProcessMessage(text) {
  const cleaned = text.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
  if (!cleaned)
    return "";
  return cleaned.length > 220 ? `${cleaned.slice(0, 217)}...` : cleaned;
}
function parseWindowsPickerOutput(stdout) {
  const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1;index >= 0; index -= 1) {
    const line = lines[index];
    if (!line.startsWith("PICKED:"))
      continue;
    const encoded = line.slice("PICKED:".length).trim();
    if (!encoded || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded))
      return null;
    const path = Buffer.from(encoded, "base64").toString("utf8").trim();
    return path ? { status: "picked", path } : null;
  }
  return lines.includes("CANCELLED") ? { status: "cancelled" } : null;
}
function runProcess(command, args, options = {}) {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    let child;
    const finish = (result) => {
      if (settled)
        return;
      settled = true;
      resolve(result);
    };
    try {
      child = spawn(command, args, {
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
        ...options.signal ? { signal: options.signal } : {}
      });
    } catch (error) {
      const failure = error;
      finish({
        code: null,
        stdout: "",
        stderr: "",
        notFound: failure.code === "ENOENT",
        aborted: failure.name === "AbortError",
        failure: failure.message || String(error)
      });
      return;
    }
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk) => {
      if (stdout.length < 64 * 1024)
        stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      if (stderr.length < 64 * 1024)
        stderr += chunk;
    });
    child.once("error", (error) => {
      finish({
        code: null,
        stdout,
        stderr,
        notFound: error.code === "ENOENT",
        aborted: error.name === "AbortError",
        failure: error.message || String(error)
      });
    });
    child.once("close", (code) => {
      finish({ code, stdout, stderr, notFound: false, aborted: false, failure: null });
    });
  });
}
function windowsPowerShellPath() {
  const root = process.env.SystemRoot || process.env.windir;
  if (root) {
    const candidate = join5(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
    if (existsSync(candidate))
      return candidate;
  }
  return "powershell.exe";
}
async function pickWindowsFolder(signal, run) {
  const encoded = Buffer.from(WINDOWS_PICKER_SCRIPT, "utf16le").toString("base64");
  const result = await run(windowsPowerShellPath(), ["-NoLogo", "-NoProfile", "-NonInteractive", "-STA", "-ExecutionPolicy", "Bypass", "-EncodedCommand", encoded], { signal });
  if (result.aborted)
    throw abortedError();
  const parsed = parseWindowsPickerOutput(result.stdout);
  if (parsed)
    return parsed;
  const detail = cleanProcessMessage(result.stderr) || cleanProcessMessage(result.failure ?? "");
  throw new Error(detail ? `Couldn't open the folder picker: ${detail}` : "Couldn't open the folder picker.");
}
async function pickMacFolder(signal, run) {
  const result = await run("osascript", ["-e", `POSIX path of (choose folder with prompt "${PICKER_TITLE}")`], { signal });
  if (result.aborted)
    throw abortedError();
  if (result.notFound)
    throw new Error("Couldn't open the folder picker: osascript is not available.");
  if (result.code === 0) {
    const path = result.stdout.trim();
    if (path)
      return { status: "picked", path };
  }
  const detail = cleanProcessMessage(result.stderr) || cleanProcessMessage(result.failure ?? "");
  if (/user cancel|\(-128\)|execution was stopped/i.test(detail))
    return { status: "cancelled" };
  throw new Error(detail ? `Couldn't open the folder picker: ${detail}` : "Couldn't open the folder picker.");
}
async function pickLinuxFolder(signal, run) {
  const home = process.env.HOME || process.env.USERPROFILE || ".";
  const pickers = [
    { command: "zenity", args: ["--file-selection", "--directory", `--title=${PICKER_TITLE}`] },
    { command: "kdialog", args: ["--getexistingdirectory", home, "--title", PICKER_TITLE] }
  ];
  for (const picker of pickers) {
    const result = await run(picker.command, picker.args, { signal });
    if (result.aborted)
      throw abortedError();
    if (result.notFound)
      continue;
    if (result.code === 0) {
      const path = result.stdout.trim();
      if (path)
        return { status: "picked", path };
    }
    const detail = cleanProcessMessage(result.stderr) || cleanProcessMessage(result.failure ?? "");
    if (result.code === 1 && !detail)
      return { status: "cancelled" };
    throw new Error(detail ? `Couldn't open the folder picker: ${detail}` : "Couldn't open the folder picker.");
  }
  throw new Error("Couldn't open the folder picker: install zenity or kdialog to choose a folder.");
}
async function pickNativeFolder(options = {}) {
  const platform = options.platform ?? process.platform;
  const run = options.run ?? runProcess;
  if (platform === "win32")
    return pickWindowsFolder(options.signal, run);
  if (platform === "darwin")
    return pickMacFolder(options.signal, run);
  return pickLinuxFolder(options.signal, run);
}

// src/service/store.ts
import { mkdir as mkdir2, open as open2, readFile as readFile7, rename as rename2, unlink as unlink2 } from "node:fs/promises";
import { join as join6 } from "node:path";
class StateWriteError extends Error {
  constructor(message) {
    super(message);
    this.name = "StateWriteError";
  }
}
function describeError3(error) {
  return error instanceof Error ? error.message : String(error);
}
function isNotFound2(error) {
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
    this.filePath = join6(dataDir, "state.json");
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
      raw = await readFile7(this.filePath, "utf8");
    } catch (error) {
      if (isNotFound2(error)) {
        this.state = emptyState();
        this.storageProblem = null;
        return { interruptedIds: [], storageError: null };
      }
      this.state = emptyState();
      this.storageProblem = `The state file could not be read (${describeError3(error)}). Writes are disabled so the file is not overwritten.`;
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
          this.storageProblem = `A start was recovered after a restart, but the change could not be saved (${describeError3(error)}). Writes are disabled so the file is not overwritten.`;
        }
      }
      return { interruptedIds, storageError: this.storageProblem };
    } catch (error) {
      this.state = emptyState();
      const reason = error instanceof StateFileError ? error.message : describeError3(error);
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
        throw new StateWriteError(`Could not save the board state (${describeError3(error)}). Nothing was changed.`);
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
    await mkdir2(this.dataDir, { recursive: true });
    this.tempCounter += 1;
    const tempPath = join6(this.dataDir, `state.json.${process.pid}.${this.tempCounter}.tmp`);
    let handle = null;
    try {
      handle = await open2(tempPath, "wx", 384);
      await handle.writeFile(json, "utf8");
      await handle.sync();
      await handle.close();
      handle = null;
      await rename2(tempPath, this.filePath);
    } catch (error) {
      if (handle)
        await handle.close().catch(() => {
          return;
        });
      await unlink2(tempPath).catch(() => {
        return;
      });
      throw error;
    }
  }
}

// src/service/http.ts
var MAX_BODY_BYTES = 256 * 1024;
var MAX_DICTATION_BYTES = 8 * 1024 * 1024;
var MAX_DICTATION_JSON_BYTES = 12 * 1024 * 1024;
var MAX_ATTACHMENT_JSON_BYTES = Math.ceil(ATTACHMENT_MAX_BYTES * 4 / 3) + 4096;
var MAX_ATTACHMENT_PREVIEW_JSON_BYTES = 5 * 1024 * 1024;
var transcribeDictationAudio = createOpenChamberDictationTranscriber();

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
function sendBytes(res, status, bytes, contentType) {
  const body = Buffer.from(bytes);
  res.writeHead(status, {
    "Content-Type": contentType,
    "Content-Length": body.byteLength,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(body);
}
function isAuthorized(req, token) {
  const header = req.headers.authorization;
  if (typeof header !== "string")
    return false;
  const given = Buffer.from(header, "utf8");
  const expected = Buffer.from(`Bearer ${token}`, "utf8");
  return given.length === expected.length && timingSafeEqual(given, expected);
}
function readRawBody(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done)
        return;
      size += chunk.length;
      if (size > maxBytes) {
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
      resolve(Buffer.concat(chunks));
    });
    req.on("error", (error) => {
      if (done)
        return;
      done = true;
      reject(error);
    });
  });
}
async function readBody(req, maxBytes = MAX_BODY_BYTES) {
  return (await readRawBody(req, maxBytes)).toString("utf8");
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
  const { service, token, picker } = options;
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
    const [defaults, agents, modelCatalog] = await Promise.all([
      service.getDefaults(),
      service.getAgents(),
      service.getModels()
    ]);
    sendJson(res, 200, {
      ok: true,
      state: snapshot.state,
      storageError: snapshot.storageError,
      defaults,
      agents,
      modelCatalog
    });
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
  if (path === "/projects/add") {
    if (method !== "POST")
      return methodNotAllowed(res, ["POST"]);
    const body = await readJson(req);
    if (!isRecord(body))
      throw new KanbanError("VALIDATION", "Request body must be a JSON object.", 400);
    const requestedPath = typeof body.path === "string" ? body.path.trim() : "";
    if (!requestedPath)
      throw new KanbanError("VALIDATION", "path is required.", 400);
    try {
      const result = await addOpenChamberProject(requestedPath);
      sendJson(res, 200, { ok: true, ...result });
    } catch (error) {
      const message = error instanceof Error ? error.message.trim() : "";
      const friendly = message.startsWith("OpenChamber's local API is unreachable") ? "Couldn't reach OpenChamber to add the project. Make sure the desktop app is running." : message.startsWith("OpenChamber desktop port") ? "Couldn't find OpenChamber's local server. Make sure the desktop app is running." : message || "Couldn't add the project.";
      throw new KanbanError("PROJECT_ADD_FAILED", friendly, 502);
    }
    return;
  }
  if (path === "/projects/pick") {
    if (method !== "POST")
      return methodNotAllowed(res, ["POST"]);
    await readBody(req);
    const started = picker.start();
    sendJson(res, 202, { ok: true, pickId: started.pickId });
    return;
  }
  const projectPickMatch = /^\/projects\/pick\/([^/]+)$/.exec(path);
  if (projectPickMatch) {
    if (method !== "GET")
      return methodNotAllowed(res, ["GET"]);
    let pickId;
    try {
      pickId = decodeURIComponent(projectPickMatch[1] ?? "");
    } catch {
      throw new KanbanError("VALIDATION", "Folder picker ID is not valid URL encoding.", 400);
    }
    if (!pickId || pickId.length > 128)
      throw new KanbanError("VALIDATION", "Folder picker ID is invalid.", 400);
    const result = await picker.poll(pickId);
    sendJson(res, 200, { ok: true, ...result });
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
  if (path === "/dictation/transcribe") {
    if (method !== "POST")
      return methodNotAllowed(res, ["POST"]);
    const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
    let audio;
    if (contentType.startsWith("application/json")) {
      const text = await readBody(req, MAX_DICTATION_JSON_BYTES);
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new KanbanError("VALIDATION", "Request body must be valid JSON.", 400);
      }
      const record = typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {};
      const encoded = typeof record.audioBase64 === "string" ? record.audioBase64.trim() : "";
      if (!encoded)
        throw new KanbanError("VALIDATION", "audioBase64 is required.", 400);
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
        throw new KanbanError("VALIDATION", "audioBase64 is not valid base64.", 400);
      }
      const decoded = Buffer.from(encoded, "base64");
      if (decoded.byteLength > MAX_DICTATION_BYTES)
        throw new BodyTooLargeError;
      audio = decoded;
    } else {
      const raw = await readRawBody(req, MAX_DICTATION_BYTES);
      if (raw.byteLength === 0)
        throw new KanbanError("VALIDATION", "Dictation audio is empty.", 400);
      audio = raw;
    }
    const result = await transcribeDictationAudio(audio);
    sendJson(res, 200, { ok: true, text: result.text });
    return;
  }
  const cardAttachmentMatch = /^\/cards\/([^/]+)\/attachments(?:\/([^/]+))?$/.exec(path);
  if (cardAttachmentMatch) {
    let cardId;
    let attachmentId;
    try {
      cardId = decodeURIComponent(cardAttachmentMatch[1] ?? "");
      attachmentId = cardAttachmentMatch[2] === undefined ? undefined : decodeURIComponent(cardAttachmentMatch[2]);
    } catch {
      throw new KanbanError("VALIDATION", "Card or attachment ID is not valid URL encoding.", 400);
    }
    if (!cardId || cardId.length > 256)
      throw new KanbanError("VALIDATION", "Card ID is invalid.", 400);
    if (attachmentId !== undefined && (!attachmentId || attachmentId.length > 256)) {
      throw new KanbanError("VALIDATION", "Attachment ID is invalid.", 400);
    }
    if (attachmentId === undefined) {
      if (method !== "POST") {
        methodNotAllowed(res, ["POST"]);
        return;
      }
      const contentType = String(req.headers["content-type"] ?? "").toLowerCase();
      let filename = url.searchParams.get("filename") ?? undefined;
      let mimeType = url.searchParams.get("mimeType") ?? undefined;
      const revisionParam = url.searchParams.get("expectedRevision");
      let expectedRevision = revisionParam === null || revisionParam === "" ? undefined : Number(revisionParam);
      let bytes;
      if (contentType.startsWith("application/json")) {
        const text = await readBody(req, MAX_ATTACHMENT_JSON_BYTES);
        let parsed;
        try {
          parsed = JSON.parse(text || "null");
        } catch {
          throw new KanbanError("VALIDATION", "Request body must be valid JSON.", 400);
        }
        if (!isRecord(parsed))
          throw new KanbanError("VALIDATION", "Attachment upload must be a JSON object.", 400);
        for (const key of Object.keys(parsed)) {
          if (!["filename", "mimeType", "dataBase64", "expectedRevision"].includes(key)) {
            throw new KanbanError("VALIDATION", `Unknown field "${key}" on attachment upload.`, 400);
          }
        }
        if (parsed.filename !== undefined)
          filename = parsed.filename;
        if (parsed.mimeType !== undefined)
          mimeType = parsed.mimeType;
        if (parsed.expectedRevision !== undefined)
          expectedRevision = parsed.expectedRevision;
        const encoded = typeof parsed.dataBase64 === "string" ? parsed.dataBase64.trim() : "";
        if (!encoded)
          throw new KanbanError("VALIDATION", "dataBase64 is required.", 400);
        if (!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded) || encoded.length % 4 !== 0) {
          throw new KanbanError("VALIDATION", "dataBase64 is not valid base64.", 400);
        }
        bytes = Buffer.from(encoded, "base64");
      } else {
        bytes = await readRawBody(req, ATTACHMENT_MAX_BYTES);
        if (mimeType === undefined || mimeType === "") {
          const headerType = String(req.headers["content-type"] ?? "").split(";")[0]?.trim().toLowerCase() ?? "";
          if (headerType && headerType !== "application/octet-stream")
            mimeType = headerType;
        }
      }
      const result = await service.addAttachment(cardId, {
        filename,
        mimeType,
        bytes,
        expectedRevision
      });
      sendJson(res, 201, { ok: true, ...result });
      return;
    }
    if (method !== "DELETE") {
      methodNotAllowed(res, ["DELETE"]);
      return;
    }
    const body = await readJson(req);
    const result = await service.removeAttachment(cardId, attachmentId, body);
    sendJson(res, 200, { ok: true, ...result });
    return;
  }
  const attachmentDataMatch = /^\/attachments\/([^/]+)(\/content)?$/.exec(path);
  if (attachmentDataMatch) {
    if (method !== "GET") {
      methodNotAllowed(res, ["GET"]);
      return;
    }
    let attachmentId;
    try {
      attachmentId = decodeURIComponent(attachmentDataMatch[1] ?? "");
    } catch {
      throw new KanbanError("VALIDATION", "Attachment ID is not valid URL encoding.", 400);
    }
    if (!attachmentId || attachmentId.length > 256)
      throw new KanbanError("VALIDATION", "Attachment ID is invalid.", 400);
    const { attachment, bytes } = await service.readAttachmentContent(attachmentId);
    if (attachmentDataMatch[2]) {
      sendBytes(res, 200, bytes, attachment.mimeType);
      return;
    }
    if (bytes.byteLength > MAX_ATTACHMENT_PREVIEW_JSON_BYTES) {
      throw new KanbanError("PAYLOAD_TOO_LARGE", "Attachment is too large for inline preview.", 413);
    }
    sendJson(res, 200, {
      ok: true,
      attachment,
      dataUrl: `data:${attachment.mimeType};base64,${bytes.toString("base64")}`
    });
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
  const picker = options.picker ?? new ProjectPickerManager;
  const resolved = { ...options, picker };
  const server = http.createServer((req, res) => {
    handleRequest(req, res, resolved).catch((error) => {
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
  server.on("close", () => picker.shutdown());
  return server;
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
