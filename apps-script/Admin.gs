// ---- Actions of the admin site -------------------------------------------------------------------------------
// The admin site (/admin/) is the operators' map plus the tools of src/admin/. The page is public, so hiding a tool in it
// protects nothing: each action listed here is refused without a token of the admin account (isAdminToken in Auth.gs).
//
// To add a tool, put its action in ADMIN_ACTIONS and its page in src/admin/AdminTools.tsx. doPost (SharedEvents.gs) sends
// every action of this list through handleAdminAction. server/admin.ts runs this same file in local development.

const ADMIN_ERROR_TEXT = "Esta acción es solo para administradores.";

const ADMIN_ACTIONS = {
  adminRemoveName: (request) => removeNameVoteOption(request.optionIdentifier),   // NameVote.gs
  adminAutoSend: () => readAutoSend(),                                             // AutoSend.gs
  adminSetAutoSend: (request) => saveAutoSend(request.isOn),                       // AutoSend.gs
};

function isAdminAction(action) {
  return Object.prototype.hasOwnProperty.call(ADMIN_ACTIONS, String(action));
}

function handleAdminAction(request) {
  if (!isAdminToken(request.token)) return { error: ADMIN_ERROR_TEXT };
  return ADMIN_ACTIONS[request.action](request);
}
