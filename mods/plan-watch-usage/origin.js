// The second look of the memory and CPU block: which terminal a program was started in when
// its parents no longer tell, such as a server that outlived its shell. Herdr puts
// HC_TERMINAL_ID=<address> in the environment of all that runs in a terminal.
// No herdr or gpui imports, so `node --test` can run it (origin.test.js).

// Environments and arguments hold secrets. awk reads them inside the pipe, and
// only process IDs and addresses come out: nothing else may be printed here.
// ps prints a process's environment right after its arguments. The first ps gives
// the arguments alone, to cut off, so the name in an argument is not taken for the
// variable. (ps writes a line break as \012, so a process is always one line.) A
// process that changed its arguments in between, or that has the name twice with
// different values, is left out.
// On Linux /proc has the environment alone, of the user's own processes only. grep names the
// few that have the variable, so the rest cost no program each.
const SCRIPT = String.raw`
  exec 2>/dev/null
  pids=$1
  PATH=/usr/bin:/bin:/usr/sbin:/sbin:$PATH
  LC_ALL=C
  export PATH LC_ALL
  if [ "$(uname)" = Linux ]; then
    for pid in $(echo "$pids" | tr , '\n' | sed 's|.*|/proc/&/environ|' | xargs grep -lz '^HC_TERMINAL_ID=' | sed 's|/environ$||; s|.*/||'); do
      printf '\001%s\n' "$pid"
      tr '\000\012\001' '\012  ' < "/proc/$pid/environ"
      echo
    done | awk '
      function tell() { if (pid != "" && found != "" && !bad) print pid, found }
      index($0, "\001") == 1 { tell(); pid = substr($0, 2); found = ""; bad = 0; next }
      index($0, "HC_TERMINAL_ID=") == 1 {
        value = substr($0, 16)
        if (value !~ /^t[0-9a-z]+$/ || length(value) > 12 || (found != "" && found != value)) bad = 1
        found = value
      }
      END { tell() }'
    exit 0
  fi
  look() { /bin/ps "$@" -o pid=,command= -p "$pids"; }
  { look -ww; echo; look -Eww; } | /usr/bin/awk '
    !environment && $0 == "" { environment = 1; next }
    { pid = $1; line = $0; sub(/^ */, "", line); line = substr(line, length(pid) + 1) }
    !environment { arguments[pid] = line; next }
    !(pid in arguments) || index(line, arguments[pid] " ") != 1 { next }
    {
      found = ""
      count = split(substr(line, length(arguments[pid]) + 2), words, / /)
      for (i = 1; i <= count; i++) {
        if (index(words[i], "HC_TERMINAL_ID=") != 1) continue
        value = substr(words[i], 16)
        if (value !~ /^t[0-9a-z]+$/ || length(value) > 12 || (found != "" && found != value)) next
        found = value
      }
      if (found != "") print pid, found
    }'
`;
export const lookUp = (pids) => ({ command: "/bin/sh", args: ["-c", SCRIPT, "plan-watch-origin", pids.join(",")] });

// pid -> address. Any other line is dropped.
export const parseOrigins = (text) => new Map(text.split("\n")
  .map((line) => /^(\d+) (t[0-9a-z]{1,11})$/.exec(line)).filter(Boolean).map(([, pid, address]) => [Number(pid), address]));
