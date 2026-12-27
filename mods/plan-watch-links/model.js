// What the link menu does, without any Herdr import so Node can test it.

// Three rows of 31 and the padding around them.
export const MENU = { width: 200, height: 103 };

// Only a file on this Mac that Herdr could resolve. For anything else the
// click goes on to Herdr's own behavior.
export function takes({ link, source } = {}) {
  return link?.kind === "file" && typeof link.path === "string" && link.path.startsWith("/") && !source?.machine;
}

// Where a local link without a path could point, to tell whether the file is
// gone. A line number at the end may also be part of the name, so both count.
// Empty when that is not certain: another machine, or a name we can't read.
export function unresolved({ link, source } = {}, home = "") {
  if (link?.kind !== "file" || link.path !== null || source?.machine || typeof link.raw !== "string") return [];
  const raw = link.raw;
  if (/^file:/i.test(raw)) {
    const uri = /^file:(?:\/\/(?:localhost)?)?(\/(?!\/)[^?#]*)/i.exec(raw);
    try { return uri ? [decodeURIComponent(uri[1])] : []; } catch { return []; }
  }
  if (raw.includes("\uFFFD")) return [];
  let path = raw;
  if (raw.startsWith("~/")) path = home && home + raw.slice(1);
  else if (!raw.startsWith("/")) path = source?.cwd ? `${source.cwd}/${raw}` : "";
  if (!path.startsWith("/")) return [];
  const bare = path.replace(/(?::\d+(?::\d+|-\d+)?|#L\d+(?:-L?\d+)?)$/, "");
  return bare === path ? [path] : [path, bare];
}

// A program and its arguments, run without a shell. The path is absolute, so
// a name that starts with a dash is never read as an option.
export const open = (path) => ["open", [path]];
export const reveal = (path) => ["open", ["-R", path]];
export const exists = (path) => ["/bin/test", ["-e", path]];

export const fileName = (path) => path.replace(/\/+$/, "").split("/").pop() || path;

// Open is what Herdr itself runs for a Cmd-click on a file.
export const ITEMS = [
  { id: "open", label: "Open", icon: "external-link", command: open, problem: "Couldn't open this file" },
  { id: "reveal", label: "Show in Finder", icon: "folder-open", command: reveal, problem: "Couldn't show this in Finder" },
  { id: "copy", label: "Copy path", icon: "copy" },
];
