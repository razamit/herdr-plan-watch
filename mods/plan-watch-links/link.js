// Cmd-click on a file link in a terminal: a small menu at the pointer.
// Web links never get here, mod.json only asks for files.
import { exec, home, notify, openOverlay } from "herdr";
import { MENU, exists, fileName, takes, unresolved } from "./model.js";

const CHECK_TIMEOUT_MS = 2000;

// Herdr gives no path for a file that is gone, and its own opener then does
// nothing you can see. True only when every reading of the link is missing.
async function gone(paths) {
  for (const path of paths) {
    const result = await exec(...exists(path), { timeout: CHECK_TIMEOUT_MS }).catch(() => null);
    if (result?.code !== 1) return false;
  }
  return paths.length > 0;
}

export async function handleLink(click) {
  if (takes(click)) {
    openOverlay({ mod: "plan-watch-links", kind: "popup", ...MENU, props: { path: click.link.path } });
    return "handled";
  }
  const paths = unresolved(click, home());
  if (await gone(paths)) notify({ title: "File not found", body: fileName(paths.at(-1)), level: "warning" });
  return "pass";
}
