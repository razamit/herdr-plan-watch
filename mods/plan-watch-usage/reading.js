// One reading of a computer's memory and CPU: the script that runs there, and what
// it printed. The same script serves macOS and Linux, here and on another machine.
// models.js has the part about models.
// No herdr or gpui imports, so `node --test` can run it (reading.test.js).
import { LISTED, MODELS, parseModels } from "./models.js";

// Terminal lists, paths, environments and arguments hold secrets. Only figures,
// process IDs, program names, model names and valid addresses may leave the script: awk drops the
// rest inside the pipe, and nothing goes to stderr. It has to run in any POSIX sh and
// awk (mawk, gawk, busybox), and writes no file.
const LIST = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "terminal.list", params: {} });

// The live terminals: "address pid created_ms" each, after an "ok". Asking for them each
// time keeps the process right when a terminal's program was replaced. With a "?" for each
// escaped quote or backslash, every second piece between quotes is a string; a terminal is an object four deep.
// Below that are its status, the program in front with its arguments, and its records.
const TERMINALS = String.raw`${LISTED}
  !ok && /"terminals"/ {
    gsub(/\\\\/, "?"); gsub(/\\"/, "?")
    count = split($0, piece, "\"")
    depth = 0; list = ""
    for (i = 1; i <= count; i += 2) {
      text = piece[i]
      if (i > 1 && text ~ /^ *:/) {
        key = piece[i - 1]; value = text; sub(/^ *: */, "", value)
        if (depth == 2) list = key
        if (depth == 4 && value == "") own[key] = piece[i + 1]
        if (depth == 4 && match(value, /^[0-9]+/)) own[key] = substr(value, 1, RLENGTH)
        if (depth == 4) part = key
        if (depth == 5) inner = key
        if (depth == 5 && part == "status" && key == "state") own["status"] = piece[i + 1]
        if (depth == 5 && part == "status" && key == "app") own["app"] = piece[i + 1]
        if (depth == 5 && part == "foreground" && key == "pid" && match(value, /^[0-9]+/)) own["claude"] = substr(value, 1, RLENGTH)
        if (depth == 6 && part == "records" && key == "state" && length(inner) == 17 && inner ~ /^a[0-9a-f]+$/) record[inner] = piece[i + 1]
      } else if (i > 1 && depth == 6 && part == "foreground" && inner == "argv") {
        value = piece[i - 1]
        if (!args++) own["program"] = value
        if (before == "--model" || before == "-m") own["model"] = value
        if (value ~ /^--model=/) own["model"] = substr(value, 9)
        before = value
      }
      for (j = 1; j <= length(text); j++) {
        mark = substr(text, j, 1)
        if (mark == "{" || mark == "[") {
          depth++
          if (depth == 3 && list == "terminals" && !ok) { ok = 1; print "ok" }
          if (depth == 4) { split("", own); split("", record); args = 0; before = "" }
        }
        if (mark == "}" || mark == "]") {
          if (depth == 4 && list == "terminals" && own["state"] == "live" && own["address"] ~ /^t[0-9a-z]+$/ && length(own["address"]) <= 12 && own["pid"] ~ /^[0-9]+$/) {
            print own["address"], own["pid"], (own["created_ms"] ~ /^[0-9]+$/ ? own["created_ms"] : "-")
            working(own, record)
          }
          depth--
        }
      }
    }
  }`;

// A program's file without its folders, but for a file named after its version.
const NAME = String.raw`
  function name(path, part, n) {
    n = split(path, part, "/")
    return part[n] ~ /^[0-9]+\.[0-9.]+$/ && part[n - 1] == "versions" ? part[n - 2] "/versions/" part[n] : part[n]
  }`;

// Linux: "pid parent kilobytes ticks start name". /proc, since ps there gives the average
// CPU of a process's whole life. A process's own name in stat stands in brackets, may hold
// spaces and brackets itself, and may be a title with arguments in it: the name of its file
// is better, and of the other only the first word is used.
const PROC = String.raw`
  BEGIN { getline line < "/proc/uptime"; split(line, up, " "); print "clock", up[1], clock }
  !files && $0 == "--" { files = 1; next }
  !files {
    if (match($0, /\/proc\/[0-9]+\/exe -> /)) {
      pid = substr($0, RSTART + 6); sub(/\/.*/, "", pid)
      path = substr($0, RSTART + RLENGTH); sub(/ \(deleted\)$/, "", path)
      program[pid] = name(path)
    }
    next
  }
  {
    file = $0 "/stat"; line = ""
    while ((getline part < file) > 0) line = line " " part
    close(file)
    if (!match(line, /^ [0-9]+ \(.*\) /)) next
    pid = $0; sub(/.*\//, "", pid)
    title = substr(line, 1, RLENGTH - 2); sub(/^ [0-9]+ \(/, "", title); sub(/^ +/, "", title); sub(/ .*/, "", title)
    if (split(substr(line, RLENGTH + 1), field, " ") < 22) next
    printf "%s %s %.0f %.0f %s %s\n", pid, field[2], field[22] * page / 1024, field[12] + field[13], field[20], (pid in program ? program[pid] : title)
  }`;

const SCRIPT = String.raw`
  exec 2>/dev/null
  PATH="/usr/bin:/bin:/usr/sbin:/sbin:$PATH:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin"
  LC_ALL=C
  export PATH LC_ALL
  terminals() {
    if [ -n "$3" ]; then printf '%s\n' "$1" | hc connect --session "$3"; else printf '%s\n' "$1" | hc connect; fi | awk '${TERMINALS}'
  }
  linux() {
    { ls -l /proc/[0-9]*/exe; echo --; printf '%s\n' /proc/[0-9]*; } | awk -v page="$page" -v clock="$clock" '${NAME}${PROC}'
  }
${MODELS}
  system=$(uname)
  case $system in
    Darwin)
      memory=$(sysctl -n hw.memsize)
      cores=$(sysctl -n hw.ncpu) ;;
    Linux)
      memory=$(awk '/^MemTotal:/ { printf "%.0f", $2 * 1024 }' /proc/meminfo)
      cores=$(getconf _NPROCESSORS_ONLN || grep -c '^processor' /proc/cpuinfo)
      page=$(getconf PAGESIZE || awk '/^KernelPageSize:/ { print $2 * 1024; exit }' /proc/self/smaps)
      clock=$(getconf CLK_TCK || echo 100) ;;
    *) exit 1 ;;
  esac
  echo "$system $memory $cores"
  echo --
  if [ "$system" = Linux ] && [ "$2" = twice ]; then linux; sleep 1; fi
  echo --
  list=$(terminals "$@")
  printf '%s\n' "$list" | sed '/^@/d'
  echo --
  date +%s
  if [ "$system" = Linux ]; then linux; else
    ps -axwwo pid=,ppid=,rss=,%cpu=,etime=,comm= | awk '${NAME}
      match($0, /^ *[0-9]+ +[0-9]+ +[0-9]+ +[0-9.,]+ +[^ ]+ +/) { print $1, $2, $3, $4, $5, name(substr($0, RLENGTH + 1)) }'
  fi
  echo --
  models "$list"
  exit 0
`;

// `twice`: take two samples of the CPU time on Linux, a second apart, as there is no
// recent one to compare with. `session`: the machine's Herdr session, when not the usual.
export const readCommand = (twice, session = null) =>
  ({ command: "/bin/sh", args: ["-c", SCRIPT, "plan-watch-load", LIST, twice ? "twice" : "once", session ?? ""] });

// What the script printed. Throws, without quoting it, when a part is missing.
// `pids` and `created` are of the live terminals there, plain shells included, by their
// addresses there. `models`: see parseModels, null without that part. `sample` is for the next reading's `previous`: the CPU time so far.
export function parseReading(text, previous = null) {
  const parts = [[]];
  for (const line of text.split("\n")) if (line === "--") parts.push([]); else parts.at(-1).push(line);
  const [[head = ""], before = [], [ok, ...live] = [], [at = "", ...lines] = [], models] = parts;
  const [, system, memory, cores] = /^(Darwin|Linux) (\d+) (\d+)$/.exec(head) ?? [];
  if (!(Number(memory) > 0) || !(Number(cores) > 0) || ok !== "ok" || !/^\d+$/.test(at)) throw new Error("incomplete reading");
  const now = Number(at) * 1000;
  const { processes, sample } = system === "Linux"
    ? parseLinux(lines, now, before.length ? sampleOf(before) : previous)
    : { processes: parseMac(lines, now), sample: null };
  if (!processes.length) throw new Error("incomplete reading");
  const found = live.map((line) => /^(t[0-9a-z]{1,11}) (\d+) (\d+|-)$/.exec(line)).filter((k) => Number(k?.[2]) > 0);
  return {
    memory: Number(memory), cores: Number(cores), processes, sample, models: models ? parseModels(models) : null,
    pids: new Map(found.map(([, address, pid]) => [address, Number(pid)])),
    created: new Map(found.map(([, address, , ms]) => [address, ms === "-" ? null : Number(ms)])),
  };
}

export function parseMac(lines, now) {
  return lines.map((line) => /^(\d+) (\d+) (\d+) ([\d.,]+) (\S+) (.*?)\s*$/.exec(line)).filter(Boolean)
    .map(([, pid, parent, rss, cpu, age, name]) => ({
      pid: Number(pid), parent: Number(parent), memory: Number(rss) * 1024, cpu: Number(cpu.replace(",", ".")),
      started: now - ageMs(age), name: programName(name),
    }));
}

// The CPU time of every process at one moment. A process is its ID and its start, as
// IDs are used again.
function sampleOf([clock, ...lines]) {
  const [, uptime, hertz] = /^clock ([\d.]+) (\d+)$/.exec(clock) ?? [];
  if (!(Number(hertz) > 0)) throw new Error("incomplete reading");
  const rows = lines.map((line) => /^(\d+) (\d+) (\d+) (\d+) (\d+) (.*)$/.exec(line)).filter(Boolean);
  return { uptime: Number(uptime), hertz: Number(hertz), rows, ticks: new Map(rows.map(([, pid, , , ticks, start]) => [`${pid} ${start}`, Number(ticks)])) };
}

// The CPU use between `previous` and now, in percent of one core as macOS gives it. NaN
// without an earlier sample, or with one from before the machine started again.
export function parseLinux(lines, now, previous) {
  const sample = sampleOf(lines);
  const { uptime, hertz, rows } = sample;
  const seconds = previous ? uptime - previous.uptime : 0;
  const processes = rows.map(([, pid, parent, rss, ticks, start, name]) => {
    // One that wasn't there yet used all its time since.
    const before = previous?.ticks.get(`${pid} ${start}`) ?? (Number(start) / hertz >= previous?.uptime - 0.1 ? 0 : Number(ticks));
    return {
      pid: Number(pid), parent: Number(parent), memory: Number(rss) * 1024,
      cpu: seconds > 0 ? Math.max(0, Number(ticks) - before) / hertz / seconds * 100 : NaN,
      started: now - (uptime - Number(start) / hertz) * 1000, name: programName(name),
    };
  });
  return { processes, sample: { uptime, ticks: sample.ticks } };
}

// ps's running time, [[days-]hours:]minutes:seconds. NaN when it is something else.
export function ageMs(text) {
  const [, days = 0, hours = 0, minutes, seconds] = /^(?:(?:(\d+)-)?(\d+):)?(\d+):(\d+)$/.exec(text) ?? [];
  return (((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds)) * 1000;
}

// The last part of a program's path. Claude Code's own file is named after its
// version (claude/versions/2.1.0): the folder above says more. From npm it is claude.exe, also
// where that ending says nothing.
export function programName(path) {
  const parts = path.split("/").filter(Boolean);
  const last = parts.at(-1) ?? "";
  if (/^\d+(\.\d+)+$/.test(last) && parts.at(-2) === "versions" && parts.length > 2) return parts.at(-3);
  return last.replace(/^-/, "").replace(/(.)\.exe$/, "$1");
}
