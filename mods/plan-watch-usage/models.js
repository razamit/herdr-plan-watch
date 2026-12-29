// How many of each model are working on a computer: the part of reading.js's script that
// finds their models, what it printed, and the line under a machine in Usage.
// No herdr or gpui imports, so `node --test` can run it (models.test.js).

// A model's id, or Claude Code's short name for one. Nothing else leaves the script.
const ID = String.raw`(claude|gpt|gemini)-[a-z0-9][a-z0-9.-]*|opus|sonnet|haiku|fable|opusplan`;
const MODEL = String.raw`
  function model(id) {
    sub(/^.*anthropic\./, "", id); sub(/[@:[].*$/, "", id)
    return length(id) <= 40 && id ~ /^(${ID})$/ ? id : "-"
  }`;

// Of the terminal list (reading.js), for each session or sub-agent that is working:
// "@ address record pid model". `record` is "-" for the session itself. `pid` is Claude
// Code's, "-" for another program, which has its model in its arguments. A sub-agent has
// "a" and 16 digits as its record; the other records, such as shells, don't count.
export const LISTED = String.raw`${MODEL}
  function working(own, record,  id, asked, pid) {
    asked = model(own["model"])
    pid = own["app"] ~ /^claude/ || own["program"] ~ /(^|\/)claude$/ ? own["claude"] : "-"
    if (pid !~ /^[0-9]+$/) pid = "-"
    if (own["status"] == "working") print "@", own["address"], "-", pid, asked
    for (id in record) if (record[id] == "working") print "@", own["address"], id, pid, (pid == "-" ? asked : "-")
  }`;

// Claude Code's own file on a process names its session, and the session's transcript has
// the model of every answer. Only the end of a transcript is read, once.
const TAIL = 131072;

// The last answer's model. A transcript holds all that was said, also text that looks like
// this and tools with a model of their own: only the model field of an answer's message
// counts, found by its place in a line that is whole.
const ANSWER = String.raw`${MODEL}
  function answer(line,  piece, count, i, j, text, value, mark, depth, key, type, id) {
    gsub(/\\\\/, "", line); gsub(/\\"/, "", line)
    count = split(line, piece, "\"")
    for (i = 1; i <= count; i += 2) {
      text = piece[i]
      if (i > 1 && text ~ /^ *:/) {
        value = text; sub(/^ *: */, "", value)
        if (depth == 1) {
          key = piece[i - 1]
          if (key == "type") type = piece[i + 1]
          if (key == "isSidechain" && value ~ /^true/ && record == "-") return "-"
        }
        if (depth == 2 && key == "message" && piece[i - 1] == "model" && value == "") id = piece[i + 1]
      }
      gsub(/[^][{}]/, "", text)
      for (j = 1; j <= length(text); j++) {
        mark = substr(text, j, 1)
        depth += mark == "{" || mark == "[" ? 1 : -1
        if (depth < 1 && (i < count || j < length(text))) return "-"
      }
    }
    return depth == 0 && type == "assistant" ? model(id) : "-"
  }
  function done(  found) {
    if (address == "") return
    found = "-"
    while (lines > 0 && found == "-") found = answer(line[lines--])
    print address, record, (found == "-" ? asked : found)
  }
  /^@ t[0-9a-z]+ (-|a[0-9a-f]+) [^ ]+$/ { done(); address = $2; record = $3; asked = $4; lines = 0; next }
  /^[{]/ && /"assistant"/ && /"model"/ { line[++lines] = $0 }
  END { done() }`;

// models "<what LISTED printed>": "address record model" each, "-" for an unknown model.
export const MODELS = String.raw`
  models() {
    claude=${"${CLAUDE_CONFIG_DIR:-$HOME/.claude}"}
    last=
    printf '%s\n' "$1" | while read -r mark address record pid asked; do
      [ "$mark" = @ ] || continue
      printf '\n@ %s %s %s\n' "$address" "$record" "$asked"
      [ "$pid" != - ] || continue
      if [ "$pid" != "$last" ]; then
        last=$pid; base=; about=
        [ -r "$claude/sessions/$pid.json" ] && while IFS= read -r text || [ -n "$text" ]; do about=$about$text; done < "$claude/sessions/$pid.json"
        id=${"${about#*\\\"sessionId\\\":}"}
        [ "$id" != "$about" ] || id=
        id=${"${id#*\\\"}"}; id=${"${id%%\\\"*}"}
        case $id in ''|*[!0-9a-zA-Z-]*) ;; *)
          for file in "$claude"/projects/*/"$id".jsonl; do
            [ -r "$file" ] || continue
            if [ -z "$base" ] || [ "$file" -nt "$base.jsonl" ]; then base=${"${file%.jsonl}"}; fi
          done ;;
        esac
      fi
      [ -n "$base" ] || continue
      if [ "$record" = - ]; then file=$base.jsonl; else file=$base/subagents/agent-$record.jsonl; fi
      [ -r "$file" ] && tail -c ${TAIL} "$file"
    done | awk '${ANSWER}'
  }`;

// What it printed: address -> { working, model, agents }, `agents` being the models of its
// sub-agents. A model is null when it is unknown.
export function parseModels(lines) {
  const models = new Map();
  for (const line of lines) {
    const [, address, record, id] = LINE.exec(line) ?? [];
    if (!address) continue;
    if (!models.has(address)) models.set(address, { working: false, model: null, agents: [] });
    const own = models.get(address), model = id === "-" ? null : id;
    if (record === "-") Object.assign(own, { working: true, model }); else own.agents.push(model);
  }
  return models;
}
const LINE = new RegExp(`^(t[0-9a-z]{1,11}) (-|a[0-9a-f]{16}) (-|${ID})$`);

// The new reading, with the last known model of the sessions that aren't working now: they
// have it at once when they start again.
export const keepModels = (models, before) => new Map([
  ...[...(before ?? [])].filter(([address]) => !models.get(address)?.working).map(([address, { model }]) => [address, { working: false, model, agents: models.get(address)?.agents ?? [] }]),
  ...[...models].filter(([address, own]) => own.working || !before?.has(address)),
]);

const FIRST = ["Opus", "Sonnet", "Fable"], OTHERS = ["Claude", "Astra", "Neon"];
const isClaude = (program) => program?.key === "claude" || /^claude\b/i.test(program?.name ?? "");

// "Opus" of claude-opus-5-6 and "Astra" of gpt-6.3-astra. Of a model that is unknown, or
// has no such name, its program's.
export function modelName(id, program) {
  if (id && !/^(gpt|gemini)-/.test(id)) {
    const [name] = id.replace(/^claude-/, "").replace(/^opusplan$/, "opus").split(/[-.]/).filter((part) => /^[a-z]{3,}$/.test(part));
    if (name) return name[0].toUpperCase() + name.slice(1);
  }
  const [name] = /^(gpt|gemini)-/.test(id ?? "") ? id.split("-").filter((part) => part === "astra" || part === "neon") : [];
  if (name) return name === "astra" ? "Astra" : "Neon";
  return isClaude(program) ? "Claude" : program?.name || "Agent";
}

// How many of each model work in these open sessions: [{ name, count, program }]. Herdr
// says which sessions work now, `models` which model each has, and their sub-agents. A
// session can be done while its sub-agents go on. Null until there is a reading.
export function workingModels(open, models) {
  if (!models) return null;
  const found = new Map();
  const add = (id, program) => {
    const name = modelName(id, program);
    // A Claude model that is none of the three comes before the unknown ones.
    const place = FIRST.includes(name) ? FIRST.indexOf(name) : OTHERS.includes(name) ? 4 + OTHERS.indexOf(name) : id && !/^(gpt|gemini)-/.test(id) ? 3 : 7;
    if (!found.has(name)) found.set(name, { name, count: 0, program, place });
    found.get(name).count += 1;
  };
  for (const s of open) {
    const own = models.get(s.address);
    if (s.status === "working") add(own?.model, s.program);
    for (const id of own?.agents ?? []) add(id, s.program);
  }
  return [...found.values()].sort((a, b) => a.place - b.place || (a.name < b.name ? -1 : 1)).map(({ name, count, program }) => ({ name, count, program }));
}

export const MODEL_ROW = 18;
const GAP = 12, INDENT = 52; // the block's padding and the room under the machine's icon
const LETTER = 7; // of the 11 px text, on the wide side
// The models in rows that fit in a panel of this width, letters for names below 320 px.
// The rows are made here and not by the panel, which has to know its height beforehand.
export function modelRows(models, width) {
  const rows = [];
  let left = 0;
  for (const m of models ?? []) {
    const label = width < 320 ? m.name.slice(0, 1).toUpperCase() : m.name;
    const wide = 20 + (label.length + String(m.count).length) * LETTER;
    if (!rows.length || left < GAP + wide) { rows.push([]); left = width - INDENT + GAP; }
    rows.at(-1).push({ ...m, label });
    left -= GAP + wide;
  }
  return rows;
}
