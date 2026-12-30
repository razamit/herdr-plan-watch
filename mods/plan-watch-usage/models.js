// How many of each model are working on a computer: the part of reading.js's script that
// finds their models, what it printed, and the line under a machine in Usage.
// No herdr or gpui imports, so `node --test` can run it (models.test.js).

// A model's id, or Claude Code's short name for one. Nothing else leaves the script.
const ID = String.raw`(claude|gpt|gemini)-[a-z0-9][a-z0-9.-]*|opus|sonnet|haiku|fable|opusplan`;
// The whole value has to be one. Around a Claude model's id can be what Bedrock and Vertex
// add: an ARN, a region, a version or a date. "[1m]" can also follow a short name.
const MODEL = String.raw`
  function model(id,  bare) {
    if (id !~ /^(gpt|gemini)-/) sub(/\[1[mM]\]$/, "", id)
    bare = id
    sub(/^(arn:aws[a-z-]*:bedrock:[a-z0-9-]*:[0-9]*:(inference-profile|foundation-model)\/)?((us|us-gov|eu|apac|jp|au|ca|global)\.)?anthropic\./, "", bare)
    if (bare ~ /^claude-/) { id = bare; sub(/(@([0-9]+|default|latest)|:[0-9]+(:[0-9]+k)?)$/, "", id) }
    return length(id) <= 40 && id ~ /^(${ID})$/ ? id : "-"
  }`;

// Of the terminal list (reading.js), for each session or sub-agent that is working:
// "@ address record pid model". `record` is "-" for the session itself. `pid` is Claude
// Code's, "codex" and its ID for Codex, "-" for another program, which has its model only in
// its arguments. A sub-agent has "a" and 16 digits as its record; the other records, such as
// shells, don't count.
export const LISTED = String.raw`${MODEL}
  function working(own, record,  id, asked, pid, codex) {
    asked = model(own["model"])
    pid = own["app"] ~ /^claude/ || own["program"] ~ /(^|\/)claude$/ ? own["claude"] : "-"
    if (pid !~ /^[0-9]+$/) pid = "-"
    codex = own["app"] ~ /^codex/ || own["program"] ~ /(^|\/)codex$/
    if (own["status"] == "working") print "@", own["address"], "-", (pid == "-" && codex && own["claude"] ~ /^[0-9]+$/ ? "codex" own["claude"] : pid), asked
    for (id in record) if (record[id] == "working") print "@", own["address"], id, pid, (pid == "-" ? asked : "-")
  }`;

// Claude Code's own file on a process names its session, and the session's transcript has
// the model of every answer. Only the end of a transcript is read. One line can be longer
// than that, such as a tool's result, so when no answer is in it, more is read, up to a limit.
const TAIL = 131072, LIMIT = 1048576;

// When each of these processes started, in seconds: " pid=start" each. macOS gives the
// time it has run, Linux the ticks since the machine started.
const STARTS = String.raw`
  starts() {
    now=$(date +%s)
    if [ "$system" = Linux ]; then
      awk -v pids="$1" -v now="$now" -v clock="$clock" 'BEGIN {
        getline line < "/proc/uptime"; split(line, up, " ")
        count = split(pids, pid, ",")
        for (i = 1; i <= count; i++) {
          file = "/proc/" pid[i] "/stat"; line = ""
          while ((getline part < file) > 0) line = line " " part
          close(file)
          if (clock > 0 && match(line, /^ [0-9]+ \(.*\) /) && split(substr(line, RLENGTH + 1), field, " ") >= 20)
            printf " %s=%.0f", pid[i], now - (up[1] - field[20] / clock)
        }
      }'
    else
      ps -o pid=,etime= -p "$1" | awk -v now="$now" '$2 ~ /^[0-9:-]+$/ {
        n = split($2, part, /[-:]/)
        printf " %s=%.0f", $1, now - part[n] - 60 * part[n - 1] - 3600 * part[n - 2] - 86400 * part[n - 3]
      }'
    fi
  }`;

// Whether a line is one whole JSON object. `said` gets its fields and those one level down,
// strings as they are and other values with a ":" in front. With a "?" for each escaped
// quote or backslash, every second piece between quotes is a string, so text that looks like
// a field is none, and a string that had one is no model.
const WHOLE = String.raw`
  function whole(line,  piece, count, i, j, text, value, mark, depth, key) {
    split("", said)
    gsub(/\\\\/, "?", line); gsub(/\\"/, "?", line)
    count = split(line, piece, "\"")
    for (i = 1; i <= count; i += 2) {
      text = piece[i]
      if (i > 1 && text ~ /^[ \t\r]*:/) {
        value = text; sub(/^[ \t\r]*:[ \t\r]*/, "", value)
        value = value == "" ? piece[i + 1] : ":" value
        if (depth == 1) { key = piece[i - 1]; said[key] = value }
        if (depth == 2) said[key, piece[i - 1]] = value
      }
      gsub(/[^][{}]/, "", text)
      for (j = 1; j <= length(text); j++) {
        mark = substr(text, j, 1)
        depth += mark == "{" || mark == "[" ? 1 : -1
        if (depth < 1 && (i < count || j < length(text))) return 0
      }
    }
    return depth == 0
  }`;

// The last answer's model, or that of Codex's last turn. A transcript holds all that was
// said, also text that looks like this and tools with a model of their own: only the model
// field of an answer's message or a turn's record counts, found by its place in a line that
// is whole. Headers start with "@", and every line of a transcript with a space. All that is
// printed has to fit its pattern here. With `again`, a session or sub-agent without a model
// is printed as LISTED did. An older turn doesn't stand in for one with a strange model or none.
const ANSWER = String.raw`${MODEL}${WHOLE}
  function answer(line) {
    if (!whole(line)) return "-"
    if (codex) {
      if (said["type"] != "turn_context") return "-"
      lines = 0
      return model(said["payload", "model"])
    }
    if (record == "-" && said["isSidechain"] ~ /^:true/) return "-"
    return said["type"] == "assistant" ? model(said["message", "model"]) : "-"
  }
  function done(  found) {
    if (address !~ /^t[0-9a-z]+$/ || length(address) > 12) return
    if (record != "-" && (record !~ /^a[0-9a-f]+$/ || length(record) != 17)) return
    found = "-"
    while (lines > 0 && found == "-") found = answer(line[lines--])
    if (again && found == "-" && pid ~ /^(codex)?[0-9]+$/) print "@", address, record, pid, model(asked)
    else print address, record, (found == "-" ? model(asked) : found)
  }
  /^@/ { done(); address = $2; record = $3; pid = $4; asked = $5; codex = pid ~ /^codex/; lines = 0; next }
  /^ [{]/ && (codex ? /"turn_context"/ : /"assistant"/ && /"model"/) { line[++lines] = substr($0, 2) }
  END { done() }`;

// Codex keeps the logs of its session open, also those of its internal reviewers, which have
// a model of their own. The first record of a log says whose it is. It is about 20 KB: one
// that is longer than this many bytes is cut, so it is not whole and the log not used.
const RECORD = 262144;
const OWN = String.raw`${WHOLE}
  NR == 1 {
    own = whole($0) && said["type"] == "session_meta" && said["payload", "source"] == "cli"
    if (("payload", "thread_source") in said && said["payload", "thread_source"] != "user") own = 0
    exit
  }
  END { exit !own }`;

// "codex<pid> file" for the log of each of these processes, given with commas between: the
// one written last, when there are more. Linux has the open files in /proc, printed here as
// lsof does. An lsof that hangs is ended after 3 seconds, and what it printed is dropped, as
// a newer log can be missing. It runs in a process group of its own (set -m), which ends
// with it, and the list ends at a line of its own: a child of lsof can't hold it open.
const LOGS = String.raw`
  opened() {
    if [ "$system" = Linux ]; then
      for pid in $(printf '%s\n' "$1" | tr , ' '); do
        echo "p$pid"
        ls -l "/proc/$pid/fd" | sed -n 's/^.* -> /n/p'
      done
    else
      {
        set -m
        lsof -a -w -n -P -p "$1" -Fn </dev/null &
        job=$!
        set +m
        ( trap 'kill $nap; exit' TERM; sleep 3 & nap=$!; wait $nap; kill -9 -$job || kill -9 $job ) >/dev/null &
        guard=$!
        wait $job
        ended=$?
        kill $guard
        kill -9 -$job
        printf '\nended %s\n' "$ended"
      } | awk '/^ended / { if ($2 <= 128) for (i = 1; i <= n; i++) print line[i]; exit } { line[++n] = $0 }'
    fi
  }
  logs() {
    opened "$1" | while IFS= read -r text; do
      case $text in
        p*) pid=${"${text#p}"}; best= ;;
        n/*/sessions/*/rollout-*.jsonl)
          file=${"${text#n}"}
          [ -f "$file" ] && [ -r "$file" ] || continue
          if [ -n "$best" ] && ! [ "$file" -nt "$best" ]; then continue; fi
          dd if="$file" bs=${RECORD} count=1 | awk '${OWN}' || continue
          best=$file
          printf 'codex%s %s\n' "$pid" "$file" ;;
      esac
    done
  }`;

// models "<what LISTED printed>": "address record model" each, "-" for an unknown model.
// `ends` does it for the last bytes of the transcripts, as many as its second argument.
// A file on a process with this ID that ran before is left alone: it was made before this
// one started. Whole seconds and two clocks can differ a little. The first line of a
// transcript's end is dropped, as it is cut, or the first of the session, which is no answer.
export const MODELS = String.raw`${STARTS}${LOGS}
  models() {
    claude=${"${CLAUDE_CONFIG_DIR:-$HOME/.claude}"}
    pids=$(printf '%s\n' "$1" | awk '$1 == "@" && $4 ~ /^[0-9]+$/ && !seen[$4]++ { printf "%s%s", comma, $4; comma = "," }')
    began=
    [ -z "$pids" ] || began="$(starts "$pids") "
    pids=$(printf '%s\n' "$1" | awk '$1 == "@" && sub(/^codex/, "", $4) && !seen[$4]++ { printf "%s%s", comma, $4; comma = "," }')
    logs=
    [ -z "$pids" ] || logs=$(logs "$pids")
    near=$(ends "$1" ${TAIL} 1)
    case $near in
      *@*)
        printf '%s\n' "$near" | sed '/^@/d'
        ends "$(printf '%s\n' "$near" | sed -n '/^@/p')" ${LIMIT} ;;
      *) printf '%s\n' "$near" ;;
    esac
  }
  ends() {
    last=
    printf '%s\n' "$1" | while read -r mark address record pid asked; do
      [ "$mark" = @ ] || continue
      printf '@ %s %s %s %s\n' "$address" "$record" "$pid" "$asked"
      case $pid in
        -) continue ;;
        codex*)
          file=$(printf '%s\n' "$logs" | sed -n "s/^$pid //p" | tail -n 1)
          [ -f "$file" ] && { tail -c "$2" "$file" | sed '1d;s/^/ /'; echo; }
          continue ;;
      esac
      if [ "$pid" != "$last" ]; then
        last=$pid; base=; about=
        [ -r "$claude/sessions/$pid.json" ] && while IFS= read -r text || [ -n "$text" ]; do about=$about$text; done < "$claude/sessions/$pid.json"
        start=${"${began#* $pid=}"}
        [ "$start" != "$began" ] || start=
        start=${"${start%% *}"}
        made=${"${about#*\\\"startedAt\\\":}"}
        made=${"${made# }"}; made=${"${made%%[!0-9]*}"}; made=${"${made%???}"}
        if [ -z "$start" ] || [ -z "$made" ] || ! [ "$made" -ge $((start - 5)) ]; then about=; fi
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
      [ -r "$file" ] && { tail -c "$2" "$file" | sed '1d;s/^/ /'; echo; }
    done | awk -v again="$3" '${ANSWER}'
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

const programKey = (program) => program?.key ?? program?.name ?? null;

// The new reading for the sessions open now, with the last known model of those that aren't
// working, which have it at once when they start again, and of those whose model could not
// be read this time. Another program in the same terminal starts anew.
export function keepModels(models, before, open) {
  const kept = new Map();
  for (const { address, program: runs } of open) {
    const program = programKey(runs), now = models.get(address), old = before?.get(address);
    const last = old?.program === program ? old.model : null;
    if (now?.working) kept.set(address, { ...now, model: now.model ?? last, program });
    else if (now || last) kept.set(address, { working: false, model: last, agents: now?.agents ?? [], program });
  }
  return kept;
}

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
// says which sessions work now, `models` (keepModels) which model each has, and their sub-agents. A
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
    const known = models.get(s.address), own = known?.program === programKey(s.program) ? known : null;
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
