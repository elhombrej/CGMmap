// ---- Vote for the application's name ------------------------------------------------------------------------
// Operators vote for one of the proposed names, and can propose others. In the page, src/nameVote/useNameVote.ts reads
// ?src=namevote and sends the two actions below; src/components/NameVotePanel.tsx shows them.
//
// Script Properties hold one entry per proposed name ("nv:option:<id>") and one per voter ("nv:vote:<name>", so a person
// has a single vote). Neither expires, and no other clean-up touches the prefix. Who proposed a name is never stored: the
// page only says who voted for what. CacheService holds a copy, so the polls do not use the Properties quota.

const NAME_VOTE_OPTION_PREFIX = "nv:option:";
const NAME_VOTE_VOTE_PREFIX = "nv:vote:";
const NAME_VOTE_CACHE_KEY = "name_vote";
const NAME_VOTE_CACHE_SECONDS = 3600;
const NAME_VOTE_MAXIMUM_OPTIONS = 30;
const NAME_VOTE_MAXIMUM_LENGTH = 40;
// The name the application has today: always the first of the list, and not stored.
const NAME_VOTE_CURRENT_NAME = { identifier: "current", name: "Mapa CGM", createdAt: 0 };

// "  Mapa  Ágil " and "mapa agil" are the same name. For the names proposed and for the voters.
function nameVoteKey(text) {
  return String(text).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
}

// GET ?src=namevote -> { options: [{ identifier, name, voterNames }], serverTime }
// The copy is rebuilt only under the lock, for the same reason as in readControllerMarks (ControllerMarks.gs).
function handleNameVote() {
  const cached = readCache(NAME_VOTE_CACHE_KEY);
  if (cached !== null) return { options: JSON.parse(cached), serverTime: Date.now() };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) return { options: readStoredNameVote(), serverTime: Date.now() };
  try {
    return answerNameVote();
  } finally {
    lock.releaseLock();
  }
}

// Reads what is stored, refreshes the copy and answers it. Called with the lock taken.
function answerNameVote() {
  const options = readStoredNameVote();
  writeCache(NAME_VOTE_CACHE_KEY, JSON.stringify(options), NAME_VOTE_CACHE_SECONDS);
  return { options: options, serverTime: Date.now() };
}

// The proposed names, oldest first, each with its voters in the order they voted. An unreadable entry is skipped.
function readStoredNameVote() {
  const allProperties = PropertiesService.getScriptProperties().getProperties();
  const readEntries = (prefix) => Object.keys(allProperties)
    .filter((key) => key.indexOf(prefix) === 0)
    .map((key) => {
      try { return Object.assign(JSON.parse(allProperties[key]), { identifier: key.slice(prefix.length) }); }
      catch (error) { console.warn("unreadable name vote entry " + key + ": " + error.message); return null; }
    })
    .filter((entry) => entry !== null);
  const votes = readEntries(NAME_VOTE_VOTE_PREFIX).sort((first, second) => first.votedAt - second.votedAt);
  return [NAME_VOTE_CURRENT_NAME]
    .concat(readEntries(NAME_VOTE_OPTION_PREFIX).sort((first, second) => first.createdAt - second.createdAt))
    .map((option) => ({
      identifier: option.identifier,
      name: option.name,
      voterNames: votes.filter((vote) => vote.optionIdentifier === option.identifier).map((vote) => vote.userName),
    }));
}

// POST {"action":"nameVote", optionIdentifier, userName}: the person's only vote; null takes it back.
// Answers the same as ?src=namevote, or { error }.
function saveNameVote(request) {
  const userName = String(request.userName || "").trim().slice(0, 40);
  if (!nameVoteKey(userName)) return { error: "Ingresá tu nombre antes de votar." };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const properties = PropertiesService.getScriptProperties();
    const propertyKey = NAME_VOTE_VOTE_PREFIX + nameVoteKey(userName);
    if (request.optionIdentifier === null) {
      properties.deleteProperty(propertyKey);
    } else {
      const isKnownOption = readStoredNameVote().some((option) => option.identifier === request.optionIdentifier);
      if (!isKnownOption) return { error: "Ese nombre ya no está en la votación." };
      properties.setProperty(propertyKey, JSON.stringify({ userName: userName, optionIdentifier: request.optionIdentifier, votedAt: Date.now() }));
    }
    return answerNameVote();
  } finally {
    lock.releaseLock();
  }
}

// POST {"action":"nameVoteOption", name}: adds a name to the list. It does not vote for it.
// Answers the same as ?src=namevote, or { error }.
function addNameVoteOption(request) {
  const name = String(request.name || "").replace(/\s+/g, " ").trim().slice(0, NAME_VOTE_MAXIMUM_LENGTH);
  if (!nameVoteKey(name)) return { error: "Escribí un nombre para agregarlo." };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const options = readStoredNameVote();
    if (options.some((option) => nameVoteKey(option.name) === nameVoteKey(name))) return { error: "Ese nombre ya está en la lista." };
    if (options.length >= NAME_VOTE_MAXIMUM_OPTIONS) return { error: "La lista está completa: votá uno de los nombres que hay." };
    const createdAt = Date.now();
    const identifier = createdAt.toString(36) + Math.floor(Math.random() * 1e6).toString(36);
    PropertiesService.getScriptProperties().setProperty(NAME_VOTE_OPTION_PREFIX + identifier, JSON.stringify({ name: name, createdAt: createdAt }));
    return answerNameVote();
  } finally {
    lock.releaseLock();
  }
}

// Takes a name out of the list, with its votes. Only for the admin site: it is called from Admin.gs, which checks the token.
// Answers the same as ?src=namevote, or { error }.
function removeNameVoteOption(optionIdentifier) {
  if (optionIdentifier === NAME_VOTE_CURRENT_NAME.identifier) return { error: "El nombre actual no se puede quitar." };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const properties = PropertiesService.getScriptProperties();
    const option = readStoredNameVote().find((item) => item.identifier === optionIdentifier);
    if (!option) return { error: "Ese nombre ya no está en la votación." };
    option.voterNames.forEach((voterName) => properties.deleteProperty(NAME_VOTE_VOTE_PREFIX + nameVoteKey(voterName)));
    properties.deleteProperty(NAME_VOTE_OPTION_PREFIX + option.identifier);
    return answerNameVote();
  } finally {
    lock.releaseLock();
  }
}
