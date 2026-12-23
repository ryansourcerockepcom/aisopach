// How the app looks: picked under View, kept in this browser, and the same in every module.

const LOOK = "aisopach-forecast/look";
// The look picked since the workstation look arrived. Before it, everyone was stored as "classic" by default, so
// only a stored "dark" (a real choice) carries over from the old key.
const LOOK_CHOSEN = "aisopach-forecast/look-chosen";
export type Look = "workstation" | "classic" | "ocean" | "dark";
export const LOOKS: [Look, string][] = [
  ["workstation", "Workstation look"],
  ["classic", "Classic look"],
  ["ocean", "Ocean look"],
  ["dark", "Dark look"],
];
export function readLook(): Look {
  const v = localStorage.getItem(LOOK_CHOSEN);
  if (v === "workstation" || v === "classic" || v === "ocean" || v === "dark") return v;
  return localStorage.getItem(LOOK) === "dark" ? "dark" : "workstation";
}
/** The workstation look is the classic one with a charcoal ribbon and its own panes on top (data-skin). */
export function applyLook(look: Look) {
  document.documentElement.dataset.look = look === "dark" ? "dark" : "classic";
  if (look === "workstation" || look === "ocean") document.documentElement.dataset.skin = look;
  else delete document.documentElement.dataset.skin;
}
export function pickLook(look: Look) {
  localStorage.setItem(LOOK_CHOSEN, look);
  applyLook(look);
}
