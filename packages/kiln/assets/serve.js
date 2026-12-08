(function () {
  var KEY = "kiln-needs-you";
  var NOTIFY_KEY = "kiln-notify";
  var body = document.body;
  var board = document.getElementById("board");
  // The Pipeline is columns or a list, chosen by a cookie the server reads. The list swaps its whole body on a refresh.
  var listMode = Boolean(board && board.classList.contains("pipeline-list"));
  var boardHtml = board ? board.innerHTML : "";
  var count = Number(body.getAttribute("data-needs-you") || "0");
  function titleFor(n) { return n > 0 ? "(" + n + ") Kiln" : "Kiln"; }
  document.title = titleFor(count);

  function note(n) {
    var raw = null;
    try { raw = localStorage.getItem(KEY); } catch (err) { raw = null; }
    try { localStorage.setItem(KEY, String(n)); } catch (err) { /* private mode */ }
    if (raw === null) return;
    var prev = Number(raw);
    if (!isFinite(prev) || n <= prev) return;
    if (notifyMode() !== "on") return;
    var added = n - prev;
    try {
      new Notification("Kiln", { body: added === 1 ? "1 job needs you" : added + " jobs need you" });
    } catch (err) { /* the browser refused the notification */ }
  }
  note(count);

  var compact = true;
  try { compact = localStorage.getItem("kiln-compact") !== "off"; } catch (err) { compact = true; }
  var repo = "";
  try { repo = localStorage.getItem("kiln-repo") || ""; } catch (err) { repo = ""; }
  var workflow = "";
  try { workflow = localStorage.getItem("kiln-workflow") || ""; } catch (err) { workflow = ""; }
  // The Done column shows the newest few; the rest sit behind "Show N more".
  // Finished work older than this is folded away. Anything not finished is always shown.
  var DONE_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
  var doneAll = false;
  try { doneAll = localStorage.getItem("kiln-done-all") === "on"; } catch (err) { doneAll = false; }

  var COMPACT = {
    on: ["expand empty columns", '<path d="M3 12h7m0 0-3-3m3 3-3 3M21 12h-7m0 0 3-3m-3 3 3 3M12 4v16"/>'],
    off: ["collapse empty columns", '<path d="M10 12H3m0 0 3-3m-3 3 3 3M14 12h7m0 0-3-3m3 3-3 3M12 4v16"/>'],
  };

  function renderCompact() {
    var pair = COMPACT[compact ? "on" : "off"];
    var button = document.getElementById("compact");
    if (!button) return;
    button.setAttribute("data-tip", pair[0]);
    button.setAttribute("aria-label", pair[0]);
    button.setAttribute("aria-pressed", compact ? "true" : "false");
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true">' + pair[1] + "</svg>";
  }

  function layout() {
    if (!board) return;
    var tracks = [];
    var columns = board.querySelectorAll(".col");
    for (var i = 0; i < columns.length; i++) {
      var col = columns[i];
      var cards = col.querySelectorAll(".card");
      var visible = 0;
      for (var c = 0; c < cards.length; c++) if (!cards[c].hidden) visible += 1;
      var slim = compact && visible === 0;
      col.classList.toggle("slim", slim);
      var fullCount = col.querySelector(".full .count");
      if (fullCount) fullCount.textContent = visible ? String(visible) : "";
      var slimCount = col.querySelector(".slim-face .count");
      if (slimCount) slimCount.textContent = String(visible);
      var empty = col.querySelector(".empty");
      if (empty) empty.hidden = visible !== 0;
      tracks.push(slim ? "var(--col-slim)" : "minmax(var(--col-min), 1fr)");
    }
    board.style.setProperty("--cols", tracks.join(" "));
  }

  // The filter box on History and the per-repo lists: hide the rows whose text lacks the query.
  function applyJobFilter() {
    var box = document.getElementById("job-filter");
    if (!box) return;
    var query = box.value.toLowerCase().trim();
    try { sessionStorage.setItem("kiln-job-filter", box.value); } catch (err) { /* private mode */ }
    var rows = document.querySelectorAll(".job");
    for (var i = 0; i < rows.length; i++) {
      rows[i].hidden = Boolean(query) && rows[i].textContent.toLowerCase().indexOf(query) === -1;
    }
    var groups = document.querySelectorAll(".state-group");
    for (var g = 0; g < groups.length; g++) {
      groups[g].hidden = Boolean(query) && groups[g].querySelectorAll(".job:not([hidden])").length === 0;
    }
    refreshBulk();
  }

  // Cleanup buttons: "Retry all" on the Needs a hand column and "Remove finished" on the job lists. The first click
  // arms a button and a second click within a few seconds acts. Jobs go one at a time through the same routes the
  // per-job buttons use, then the page reloads and shows what happened.
  function retryIds() {
    var cards = document.querySelectorAll('.board .col[data-column="needs-hand"] .card:not([hidden]), .pipeline-list .pl-row[data-column="needs-hand"]:not([hidden])');
    var ids = [];
    for (var i = 0; i < cards.length; i++) {
      if (cards[i].querySelector("form.retry") && cards[i].getAttribute("data-job")) ids.push(cards[i].getAttribute("data-job"));
    }
    return ids;
  }
  function removeIds() {
    var rows = document.querySelectorAll('.job[data-column="done"][data-removable="true"]:not([hidden])');
    var ids = [];
    for (var i = 0; i < rows.length; i++) if (rows[i].getAttribute("data-job")) ids.push(rows[i].getAttribute("data-job"));
    return ids;
  }
  function jobCount(n) { return n + (n === 1 ? " job" : " jobs"); }
  var BULK = [
    {
      id: "retry-all", route: "retry", ids: retryIds, doing: "Retrying", done: "Retried",
      label: function (n) { return "Retry all (" + n + ")"; },
      confirm: function (n) { return "Retry " + jobCount(n) + "? Click again"; },
    },
    {
      id: "remove-finished", route: "remove", ids: removeIds, doing: "Removing", done: "Removed",
      label: function (n) { return "Remove finished (" + n + ")"; },
      confirm: function (n) { return "Remove " + jobCount(n) + "? This cannot be undone. Click again"; },
    },
  ];
  var bulkArmed = "";
  var bulkTimer = 0;
  function bulkNote(text) {
    var el = document.getElementById("bulk-status");
    if (el) el.textContent = text;
  }
  function refreshBulk() {
    for (var i = 0; i < BULK.length; i++) {
      var button = document.getElementById(BULK[i].id);
      if (!button) continue;
      var n = BULK[i].ids().length;
      var armed = bulkArmed === BULK[i].id && n > 0;
      button.hidden = n === 0;
      button.setAttribute("aria-pressed", armed ? "true" : "false");
      button.textContent = armed ? BULK[i].confirm(n) : BULK[i].label(n);
    }
  }
  function runBulk(def) {
    var ids = def.ids();
    if (ids.length === 0) return;
    actionPending = true;
    var ok = 0;
    var failed = [];
    var at = 0;
    function finish() {
      var note = def.done + " " + jobCount(ok) + ".";
      if (failed.length > 0) {
        var seen = [];
        for (var i = 0; i < failed.length; i++) if (seen.indexOf(failed[i]) === -1) seen.push(failed[i]);
        note += " Skipped " + failed.length + ": " + seen.slice(0, 2).join("; ") + (seen.length > 2 ? "; and more" : "");
      }
      try { sessionStorage.setItem("kiln-bulk-note", note); } catch (err) { /* private mode */ }
      location.reload();
    }
    function next() {
      if (at >= ids.length) { finish(); return; }
      var id = ids[at];
      at += 1;
      bulkNote(def.doing + " " + at + " of " + ids.length + "\u2026");
      fetch("/api/jobs/" + encodeURIComponent(id) + "/" + def.route, {
        method: "POST",
        headers: { Accept: "application/json", "X-Kiln-CSRF": bodyCsrf() },
      })
        .then(function (response) {
          return response.json().catch(function () { return {}; }).then(function (data) { return { ok: response.ok, data: data }; });
        })
        .then(function (result) {
          if (result.ok) ok += 1;
          else failed.push(result.data && result.data.error ? String(result.data.error) : "request failed");
          next();
        })
        .catch(function () { failed.push("request failed"); next(); });
    }
    next();
  }

  function applyRepo() {
    var cards = document.querySelectorAll(".board .card, .pipeline-list .pl-row");
    for (var i = 0; i < cards.length; i++) {
      var cardRepo = cards[i].getAttribute("data-repo") || "";
      var cardWorkflow = cards[i].getAttribute("data-workflow") || "";
      var hideRepo = Boolean(repo) && cardRepo !== repo;
      var hideWorkflow = Boolean(workflow) && cardWorkflow !== workflow;
      cards[i].hidden = hideRepo || hideWorkflow;
    }
    var doneCards = document.querySelectorAll('.board .col[data-column="done"] .card, .pipeline-list .pl-row[data-column="done"]');
    var cutoff = Date.now() - DONE_WINDOW_MS;
    var older = 0;
    for (var d = 0; d < doneCards.length; d++) {
      if (doneCards[d].hidden) { doneCards[d].classList.remove("beyond"); continue; }
      var latest = Date.parse(doneCards[d].getAttribute("data-latest") || "");
      var isOlder = Number.isFinite(latest) && latest < cutoff;
      if (isOlder) older += 1;
      doneCards[d].classList.toggle("beyond", !doneAll && isOlder);
    }
    var more = document.getElementById("done-more");
    if (more) {
      more.hidden = older === 0;
      more.textContent = doneAll ? "Show this week only" : "Show " + older + " older";
      more.setAttribute("aria-pressed", doneAll ? "true" : "false");
    }
    // In the list, each lane shows how many of its rows pass the filters, and a lane with none disappears.
    var lanes = document.querySelectorAll(".pipeline-list .pl-lane");
    for (var l = 0; l < lanes.length; l++) {
      var visibleRows = lanes[l].querySelectorAll(".pl-row:not([hidden])").length;
      var laneCount = lanes[l].querySelector("[data-pl-count]");
      if (laneCount) laneCount.textContent = String(visibleRows);
      lanes[l].hidden = visibleRows === 0;
    }
    var chips = document.querySelectorAll(".repo-f");
    for (var j = 0; j < chips.length; j++) {
      chips[j].setAttribute("aria-pressed", (chips[j].getAttribute("data-repo") || "") === repo ? "true" : "false");
    }
    var flows = document.querySelectorAll(".wf-f");
    for (var k = 0; k < flows.length; k++) {
      flows[k].setAttribute("aria-pressed", (flows[k].getAttribute("data-workflow") || "") === workflow ? "true" : "false");
    }
    refreshBulk();
    layout();
  }

  function visibleSheet() {
    var sheets = document.querySelectorAll(".sheet");
    for (var i = 0; i < sheets.length; i++) if (!sheets[i].hidden) return sheets[i];
    return null;
  }

  function bodyCsrf() {
    return body.getAttribute("data-csrf") || "";
  }

  function esc(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (ch) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[ch];
    });
  }

  function verdictTone(first) {
    if (/^(VERDICT:\s*PASS|APPROVE|STATUS:\s*READY)/.test(first)) return "good";
    if (/^VERDICT:\s*CHANGES/.test(first)) return "warn";
    if (/^(ESCALATE|STATUS:\s*BLOCKED|VERDICT:\s*ESCALATE|VERDICT:\s*BLOCKED)/.test(first)) return "stop";
    return "";
  }

  function inline(value) {
    var codes = [];
    var text = esc(value)
      .replace(/`([^`]+)`/g, function (_match, code) {
        codes.push(code);
        return "\u0000" + (codes.length - 1) + "\u0000";
      })
      .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    return text.replace(/\u0000(\d+)\u0000/g, function (_match, index) {
      return "<code>" + codes[Number(index)] + "</code>";
    });
  }

  function markdown(src) {
    var lines = String(src).replace(/\r/g, "").split("\n");
    var i = 0;
    var html = "";
    var tone = verdictTone(lines[0] ? lines[0].trim() : "");
    if (tone) {
      html += '<div class="verdict ' + tone + '">' + esc(lines[0].trim()) + "</div>";
      i = 1;
    }
    function isList(line) { return /^\s*([-*+]|\d+\.)\s+/.test(line); }
    function isBlock(line) { return /^(#{1,6}\s|```|\|)/.test(line) || isList(line); }
    while (i < lines.length) {
      var line = lines[i];
      if (!line.trim()) { i += 1; continue; }
      if (line.indexOf("```") === 0) {
        var fence = [];
        i += 1;
        while (i < lines.length && lines[i].indexOf("```") !== 0) fence.push(lines[i++]);
        i += 1;
        html += "<pre><code>" + esc(fence.join("\n")) + "</code></pre>";
        continue;
      }
      var heading = /^(#{1,6})\s+(.*)$/.exec(line);
      if (heading) {
        var level = Math.min(heading[1].length, 3);
        html += "<h" + level + ">" + inline(heading[2]) + "</h" + level + ">";
        i += 1;
        continue;
      }
      if (line.indexOf("|") === 0) {
        var rows = [];
        while (i < lines.length && lines[i].indexOf("|") === 0) rows.push(lines[i++]);
        html += "<table>";
        var bodyRow = 0;
        for (var r = 0; r < rows.length; r++) {
          if (/^\|[\s:|-]+\|$/.test(rows[r])) continue;
          var cells = rows[r].replace(/^\||\|$/g, "").split("|");
          var tag = bodyRow === 0 ? "th" : "td";
          html += "<tr>";
          for (var cell = 0; cell < cells.length; cell++) html += "<" + tag + ">" + inline(cells[cell].trim()) + "</" + tag + ">";
          html += "</tr>";
          bodyRow += 1;
        }
        html += "</table>";
        continue;
      }
      if (isList(line)) {
        var ordered = /^\s*\d+\./.test(line);
        var items = [];
        while (i < lines.length && (isList(lines[i]) || (/^\s{2,}\S/.test(lines[i]) && items.length))) {
          var item = lines[i++];
          if (isList(item)) items.push(item.replace(/^\s*([-*+]|\d+\.)\s+/, ""));
          else items[items.length - 1] += " " + item.trim();
        }
        html += ordered ? "<ol>" : "<ul>";
        for (var n = 0; n < items.length; n++) html += "<li>" + inline(items[n]) + "</li>";
        html += ordered ? "</ol>" : "</ul>";
        continue;
      }
      var paragraph = [];
      while (i < lines.length && lines[i].trim() && !isBlock(lines[i])) paragraph.push(lines[i++]);
      html += "<p>" + inline(paragraph.join(" ")) + "</p>";
    }
    return html;
  }

  function renderFile(sheet) {
    var current = sheet.querySelector("button.file.on");
    var id = current ? current.getAttribute("data-file") || "" : "";
    var src = null;
    if (id && window.CSS && CSS.escape) src = sheet.querySelector('.src[data-file="' + CSS.escape(id) + '"]');
    var view = sheet.querySelector("[data-view]");
    if (!view) return;
    var text = src ? src.textContent || "" : "";
    view.innerHTML = text ? markdown(localizeIso(text)) : '<p class="empty">Nothing written yet.</p>';
  }

  function relativeTime(iso) {
    var date = new Date(iso);
    if (!isFinite(date.getTime())) return iso;
    var delta = Date.now() - date.getTime();
    var future = delta < 0;
    var abs = Math.abs(delta);
    var sec = Math.round(abs / 1000);
    if (sec < 45) return future ? "in a moment" : "just now";
    var min = Math.round(sec / 60);
    var prefix = future ? "in " : "";
    var suffix = future ? "" : " ago";
    if (min < 60) return prefix + min + "m" + suffix;
    var hr = Math.round(min / 60);
    if (hr < 36) return prefix + hr + "h" + suffix;
    var day = Math.round(hr / 24);
    if (day < 14) return prefix + day + "d" + suffix;
    return date.toLocaleString();
  }

  function localTime(iso, mode) {
    var date = new Date(iso);
    if (!isFinite(date.getTime())) return iso;
    if (mode === "clock" || mode === false) return date.toLocaleTimeString();
    if (mode === "date") return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
    if (mode === "rel") return relativeTime(iso);
    return date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  }

  function localizeIso(text) {
    return String(text).replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})/g, function (iso) {
      return localTime(iso, true);
    });
  }

  function localizeTimes(root) {
    var nodes = (root || document).querySelectorAll("time[datetime]");
    for (var i = 0; i < nodes.length; i++) {
    var iso = nodes[i].getAttribute("datetime");
    if (iso) nodes[i].textContent = localTime(iso, nodes[i].getAttribute("data-time") || "local");
    }
  }

  function openJob(id) {
    if (!id) return;
    var sheets = document.querySelectorAll(".sheet");
    var found = null;
    for (var i = 0; i < sheets.length; i++) {
      var match = sheets[i].getAttribute("data-job") === id;
      sheets[i].hidden = !match;
      if (match) found = sheets[i];
    }
    if (!found) return;
    body.classList.add("open");
    renderFile(found);
    try { localStorage.setItem("kiln-drawer", id); } catch (err) { /* private mode */ }
  }

  function closeDrawer() {
    body.classList.remove("open");
    var sheets = document.querySelectorAll(".sheet");
    for (var i = 0; i < sheets.length; i++) sheets[i].hidden = true;
    try { localStorage.removeItem("kiln-drawer"); } catch (err) { /* private mode */ }
  }

  var notifyAsking = false;

  function notifyPref() {
    try { return localStorage.getItem(NOTIFY_KEY) === "off" ? "off" : "on"; }
    catch (err) { return "on"; }
  }

  function setNotifyPref(value) {
    try { localStorage.setItem(NOTIFY_KEY, value); } catch (err) { /* private mode */ }
  }

  function notifyMode() {
    if (typeof Notification === "undefined") return "unavailable";
    if (Notification.permission === "denied") return "blocked";
    if (Notification.permission === "granted") return notifyPref() === "off" ? "off" : "on";
    return "ask";
  }

  function notifyCopy(mode) {
    if (mode === "unavailable") return { label: "Notifications unavailable", note: "" };
    if (mode === "blocked") return { label: "Notifications blocked", note: "Allow notifications for this site in the browser." };
    if (mode === "on") return { label: "Notifications on", note: "" };
    return { label: "Notify me", note: "" };
  }

  function renderNotify() {
    var button = document.getElementById("notify");
    if (!button) return;
    var mode = notifyMode();
    var copy = notifyCopy(mode);
    button.hidden = false;
    button.disabled = mode === "unavailable";
    button.setAttribute("data-state", mode);
    button.setAttribute("aria-pressed", mode === "on" ? "true" : "false");
    button.setAttribute("aria-label", copy.label);
    if (copy.note) button.setAttribute("aria-describedby", "notify-note");
    else button.removeAttribute("aria-describedby");
    var label = document.getElementById("notify-label");
    if (label) label.textContent = copy.label;
    var note = document.getElementById("notify-note");
    if (note) {
      note.hidden = !copy.note;
      note.textContent = copy.note;
    }
  }

  function askNotify() {
    if (notifyAsking || typeof Notification === "undefined" || !Notification.requestPermission) return;
    notifyAsking = true;
    var pending = Notification.requestPermission();
    var done = function () {
      notifyAsking = false;
      if (typeof Notification !== "undefined" && Notification.permission === "granted") setNotifyPref("on");
      renderNotify();
    };
    if (pending && typeof pending.then === "function") pending.then(done, done);
    else done();
  }

  var titleDirty = false;
  var sourceKind = "prompt";
  var specPath = "";
  var ticketsDir = "";
  var fsPath = "";
  var sending = false;
  var intakeTouched = {};
  var intakeSubmitTried = false;
  var FS_KEY = "kiln-fs-dir";

  function pickLimit() {
    var n = Number(body.getAttribute("data-pick-limit") || "5");
    return n > 0 ? n : 5;
  }

  function selectedRepo() {
    var box = document.getElementById("repo-pick");
    return box ? box.getAttribute("data-value") || "" : "";
  }

  function intakeRepoPath() {
    var box = document.getElementById("repo-pick");
    return box ? box.getAttribute("data-path") || "" : "";
  }

  function selectedHasTest() {
    var box = document.getElementById("repo-pick");
    if (!box) return true;
    var flag = box.getAttribute("data-has-test");
    if (flag === null || flag === "") return true;
    return flag !== "false";
  }

  function selectedNeedsTest() {
    var select = document.getElementById("workflow");
    if (select && select.options && select.selectedIndex >= 0) {
      var opt = select.options[select.selectedIndex];
      return Boolean(opt && opt.getAttribute("data-needs-test") === "true");
    }
    var host = document.getElementById("workflow-pick");
    if (!host) return false;
    var pressed = host.querySelector('[data-workflow][aria-pressed="true"]');
    return Boolean(pressed && pressed.getAttribute("data-needs-test") === "true");
  }

  function selectedWorkflow() {
    var select = document.getElementById("workflow");
    if (select) return select.value || "";
    var host = document.getElementById("workflow-pick");
    return host ? host.getAttribute("data-workflow") || "" : "";
  }

  function setFieldError(id, message, reveal) {
    var el = document.getElementById(id);
    if (!el) return;
    var on = Boolean(message) && reveal;
    el.hidden = !on;
    el.textContent = on ? message : "";
    var field = el.closest(".field");
    if (!field) return;
    var control = field.querySelector("textarea, input, select, [role='combobox'], [role='group']");
    if (!control) return;
    if (on) control.setAttribute("aria-invalid", "true");
    else control.removeAttribute("aria-invalid");
  }

  function showFieldError(name) {
    return intakeSubmitTried || intakeTouched[name] === true;
  }

  function syncValidity() {
    var repo = selectedRepo();
    var workflow = selectedWorkflow();
    var source = sourceBody();
    var prompt = source.kind === "prompt" && !String(source.text || "").trim() ? "Prompt is required." : "";
    var spec = source.kind === "spec" && !source.path ? "Choose a spec file." : "";
    var tickets = source.kind === "tickets" && !source.dir ? "Choose a tickets folder." : "";
    var jira = source.kind === "jira" && !source.key ? "Enter a Jira issue." : "";
    setFieldError("repo-error", repo ? "" : "Choose a repo.", showFieldError("repo"));
    setFieldError("workflow-error", workflow ? "" : "Choose a workflow.", showFieldError("workflow"));
    setFieldError("prompt-error", prompt, showFieldError("prompt"));
    setFieldError("source-error", spec || tickets, showFieldError("source"));
    setFieldError("jira-error", jira, showFieldError("jira"));
    var blocked = !repo || !workflow || Boolean(prompt || spec || tickets || jira);
    var warn = document.getElementById("intake-warn");
    if (warn) {
      var missingTest = Boolean(repo) && selectedNeedsTest() && !selectedHasTest();
      warn.hidden = !missingTest;
      warn.textContent = missingTest
        ? repo + " has no test command. You can still add this job. It stays blocked until Settings > Repos sets a test command."
        : "";
    }
    var submit = document.getElementById("add-submit");
    if (submit) submit.disabled = blocked || sending;
    var preview = document.getElementById("preview-job");
    if (preview) preview.disabled = blocked || sending;
    return !blocked;
  }

  function testFlag(repo) {
    if (!repo || repo.hasTest === undefined || repo.hasTest === null || repo.hasTest === "") return "";
    return repo.hasTest === false || repo.hasTest === "false" || repo.hasTest === "0" || repo.hasTest === 0 ? "0" : "1";
  }

  function hasTestAttr(repo) {
    var flag = testFlag(repo);
    if (!flag) return "";
    return ' data-has-test="' + (flag === "1" ? "true" : "false") + '"';
  }

  function applyHasTest(box, repo) {
    var flag = testFlag(repo);
    if (!flag) box.removeAttribute("data-has-test");
    else box.setAttribute("data-has-test", flag === "1" ? "true" : "false");
  }

  function repoListKey(repos) {
    var parts = [];
    for (var i = 0; i < repos.length; i++) {
      var repo = repos[i];
      if (!repo || !repo.name) continue;
      parts.push(repo.name + "\t" + (repo.path || "") + "\t" + testFlag(repo));
    }
    return parts.join("\n");
  }

  function paintRepos(repos) {
    var box = document.getElementById("repo-pick");
    if (!box) return;
    var items = [];
    for (var i = 0; i < repos.length; i++) if (repos[i] && repos[i].name) items.push(repos[i]);
    var key = repoListKey(items);
    if (box.getAttribute("data-list") === key) return;
    var current = box.getAttribute("data-value") || "";
    var selected = null;
    for (var s = 0; s < items.length; s++) if (items[s].name === current) selected = items[s];
    if (!selected && items.length) selected = items[0];
    var value = selected ? selected.name : "";
    var path = selected ? (selected.path || "") : "";
    var mode = !items.length ? "empty" : items.length > pickLimit() ? "select" : "chips";
    var html = "";
    if (mode === "empty") html = '<p class="empty">No repos are registered.</p>';
    if (mode === "chips") {
      for (var c = 0; c < items.length; c++) {
        var chip = items[c];
        var pressed = chip.name === value;
        html += '<button type="button" class="pick" data-repo="' + esc(chip.name) + '" data-path="' + esc(chip.path || "") + '"' + hasTestAttr(chip) + ' aria-pressed="' + (pressed ? "true" : "false") + '">' + esc(chip.name) + "</button>";
      }
    }
    if (mode === "select") {
      html = '<input id="repo-pick-query" class="combo-input" type="text" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="repo-pick-list" aria-labelledby="repo-label" placeholder="Search repos" value="' + esc(value) + '" autocomplete="off" spellcheck="false">';
      html += '<ul class="combo-list" id="repo-pick-list" role="listbox" hidden>';
      for (var o = 0; o < items.length; o++) {
        var opt = items[o];
        html += '<li role="option" id="repo-opt-' + o + '" data-value="' + esc(opt.name) + '" data-path="' + esc(opt.path || "") + '"' + hasTestAttr(opt) + ' aria-selected="' + (opt.name === value ? "true" : "false") + '">' + esc(opt.name) + "</li>";
      }
      html += '<li class="empty" role="presentation" hidden>No matching repos.</li></ul>';
    }
    box.className = mode === "select" ? "combo" : "picks";
    box.setAttribute("data-mode", mode);
    box.setAttribute("data-value", value);
    box.setAttribute("data-path", path);
    applyHasTest(box, selected);
    box.setAttribute("data-list", key);
    if (mode === "select") {
      box.removeAttribute("role");
      box.removeAttribute("aria-labelledby");
    } else {
      box.setAttribute("role", "group");
      box.setAttribute("aria-labelledby", "repo-label");
    }
    box.innerHTML = html;
    syncValidity();
  }

  function visibleOptions(box) {
    var all = box.querySelectorAll("[role='option']");
    var out = [];
    for (var i = 0; i < all.length; i++) if (!all[i].hidden) out.push(all[i]);
    return out;
  }

  function applyComboFilter(box, query) {
    var q = String(query || "").trim().toLowerCase();
    var options = box.querySelectorAll("[role='option']");
    var shown = 0;
    for (var i = 0; i < options.length; i++) {
      var name = (options[i].getAttribute("data-value") || options[i].textContent || "").toLowerCase();
      var hide = q.length > 0 && name.indexOf(q) === -1;
      options[i].hidden = hide;
      if (!hide) shown += 1;
    }
    var empty = box.querySelector(".combo-list .empty");
    if (empty) empty.hidden = shown !== 0;
    setComboActive(box, 0);
  }

  function setComboActive(box, index) {
    var options = visibleOptions(box);
    var input = box.querySelector("[role='combobox']");
    if (!options.length) {
      box.removeAttribute("data-active");
      if (input) input.removeAttribute("aria-activedescendant");
      return;
    }
    if (index < 0) index = options.length - 1;
    if (index >= options.length) index = 0;
    box.setAttribute("data-active", String(index));
    for (var i = 0; i < options.length; i++) options[i].classList.toggle("active", i === index);
    if (input && options[index].id) input.setAttribute("aria-activedescendant", options[index].id);
  }

  function openCombo(box, filter) {
    if (!box) return;
    var list = box.querySelector("[role='listbox']");
    var input = box.querySelector("[role='combobox']");
    if (!list || !input) return;
    list.hidden = false;
    input.setAttribute("aria-expanded", "true");
    applyComboFilter(box, filter ? input.value : "");
  }

  function closeCombo(box) {
    var list = box.querySelector("[role='listbox']");
    var input = box.querySelector("[role='combobox']");
    if (list) list.hidden = true;
    if (input) {
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
      var selected = box.querySelector('[role="option"][aria-selected="true"]');
      var label = selected && selected.getAttribute("data-label");
      input.value = label || box.getAttribute("data-value") || "";
    }
    box.removeAttribute("data-active");
  }

  function closeCombos(except) {
    var boxes = document.querySelectorAll(".combo");
    for (var i = 0; i < boxes.length; i++) if (boxes[i] !== except) closeCombo(boxes[i]);
  }

  function chooseComboOption(box, option) {
    if (!box || !option) return;
    var value = option.getAttribute("data-value") || "";
    box.setAttribute("data-value", value);
    if (option.hasAttribute("data-path")) box.setAttribute("data-path", option.getAttribute("data-path") || "");
    if (option.hasAttribute("data-has-test")) box.setAttribute("data-has-test", option.getAttribute("data-has-test") || "");
    else box.removeAttribute("data-has-test");
    var options = box.querySelectorAll("[role='option']");
    for (var i = 0; i < options.length; i++) {
      options[i].setAttribute("aria-selected", options[i] === option ? "true" : "false");
    }
    closeCombo(box);
    var input = box.querySelector("[role='combobox']");
    if (input && option.hasAttribute("data-label")) input.value = option.getAttribute("data-label") || "";
    syncValidity();
  }

  function showIntakeError(message) {
    var el = document.getElementById("intake-error");
    if (!el) return;
    el.hidden = !message;
    el.textContent = message || "";
  }

  function titleFromPrompt(text) {
    var lines = String(text).split(/\n/);
    for (var i = 0; i < lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      if (line.length <= 80) return line;
      return line.slice(0, 77) + "...";
    }
    return "";
  }

  function titleFromMarkdown(text) {
    var lines = String(text).split(/\n/);
    for (var i = 0; i < lines.length; i++) {
      var match = /^#\s+(.+?)\s*$/.exec(lines[i]);
      if (match) return match[1];
    }
    return "";
  }

  function setPicked(text) {
    var el = document.getElementById("picked");
    if (el) el.textContent = text || "";
  }

  function renderListing(data) {
    fsPath = data.path || "";
    try { localStorage.setItem(FS_KEY, fsPath); } catch (err) { /* private mode */ }
    var host = document.getElementById("browser");
    if (!host) return;
    var html = '<div class="branch">' + esc(fsPath) + "</div>";
    if (data.parent) html += '<button type="button" class="fs-up" data-path="' + esc(data.parent) + '">Up</button>';
    var entries = data.entries || [];
    html += '<div class="fs-list">';
    if (!entries.length) html += '<div class="empty">Nothing here.</div>';
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      html += '<button type="button" class="fs-item" data-kind="' + esc(entry.kind) + '" data-path="' + esc(entry.path) + '">' + esc(entry.name) + "</button>";
    }
    html += "</div>";
    if (sourceKind === "tickets") html += '<button type="button" class="fs-use" data-path="' + esc(fsPath) + '">Use this folder</button>';
    host.innerHTML = html;
    if (sourceKind === "tickets") setPicked(fsPath);
    syncValidity();
  }

  function chooseSpec(data) {
    specPath = data.path || "";
    setPicked(specPath);
    if (!titleDirty) {
      var heading = titleFromMarkdown(data.preview || "");
      var input = document.getElementById("job-title");
      if (input && heading) input.value = heading;
    }
    syncValidity();
  }

  function loadFs(path, fallback) {
    var query = path ? "?path=" + encodeURIComponent(path) : "";
    fetch("/api/fs" + query, { cache: "no-store", headers: { Accept: "application/json" } })
      .then(function (response) {
        return response.json().then(function (data) { return { ok: response.ok, data: data }; });
      })
      .then(function (result) {
        if (!result.ok) {
          if (fallback && path) {
            loadFs("", false);
            return;
          }
          showIntakeError((result.data && result.data.error) || "Could not list that directory.");
          return;
        }
        showIntakeError("");
        if (result.data.kind === "file") chooseSpec(result.data);
        else renderListing(result.data);
      })
      .catch(function () { showIntakeError("Could not list that directory."); });
  }

  function openBrowser() {
    var start = "";
    try { start = localStorage.getItem(FS_KEY) || ""; } catch (err) { start = ""; }
    if (!start) start = intakeRepoPath();
    loadFs(start, true);
  }

  function setSource(kind) {
    sourceKind = kind || "prompt";
    var buttons = document.querySelectorAll("#add-form [data-source]");
    for (var i = 0; i < buttons.length; i++) {
      buttons[i].setAttribute("aria-pressed", buttons[i].getAttribute("data-source") === sourceKind ? "true" : "false");
    }
    var panes = document.querySelectorAll("#add-form [data-pane]");
    for (var j = 0; j < panes.length; j++) panes[j].hidden = panes[j].getAttribute("data-pane") !== sourceKind;
    var browserField = document.getElementById("browser-field");
    if (browserField) browserField.hidden = sourceKind !== "spec" && sourceKind !== "tickets";
    var label = document.getElementById("browser-label");
    if (label) label.textContent = sourceKind === "tickets" ? "Tickets folder" : "Spec file";
    var titleField = document.getElementById("title-field");
    var issueField = document.getElementById("issue-field");
    var afterField = document.getElementById("after-field");
    var preview = document.getElementById("preview-job");
    if (titleField) titleField.hidden = sourceKind === "tickets" || sourceKind === "jira";
    if (issueField) issueField.hidden = sourceKind === "tickets" || sourceKind === "jira";
    if (afterField) afterField.hidden = sourceKind === "tickets";
    if (preview) preview.hidden = sourceKind !== "tickets" && sourceKind !== "jira";
    var pre = document.getElementById("intake-preview");
    if (pre) { pre.hidden = true; pre.textContent = ""; }
    showIntakeError("");
    if (sourceKind === "prompt" && !titleDirty) {
      var promptBox = document.getElementById("prompt-text");
      var title = document.getElementById("job-title");
      if (promptBox && title) title.value = titleFromPrompt(promptBox.value);
    }
    if (sourceKind === "spec" || sourceKind === "tickets") openBrowser();
    syncValidity();
  }

  function openIntake() {
    var sheets = document.querySelectorAll(".sheet");
    for (var i = 0; i < sheets.length; i++) sheets[i].hidden = sheets[i].id !== "intake";
    body.classList.add("open");
    try { localStorage.removeItem("kiln-drawer"); } catch (err) { /* private mode */ }
    setSource(sourceKind || "prompt");
  }

  function sourceBody() {
    if (sourceKind === "prompt") {
      var promptBox = document.getElementById("prompt-text");
      return { kind: "prompt", text: promptBox ? promptBox.value : "" };
    }
    if (sourceKind === "spec") return { kind: "spec", path: specPath };
    if (sourceKind === "tickets") return { kind: "tickets", dir: ticketsDir || fsPath };
    var key = document.getElementById("jira-key");
    return { kind: "jira", key: key ? key.value.trim() : "" };
  }

  function submitIntake(dryRun) {
    if (sending) return;
    intakeSubmitTried = true;
    if (!syncValidity()) return;
    var repo = selectedRepo();
    var workflow = selectedWorkflow();
    var source = sourceBody();
    var payload = { repo: repo, workflow: workflow, source: source };
    if (dryRun) payload.dryRun = true;
    if (sourceKind === "prompt" || sourceKind === "spec") {
      var issue = document.getElementById("job-issue");
      if (issue && issue.value.trim()) payload.issue = issue.value.trim();
      var title = document.getElementById("job-title");
      if (title && titleDirty) payload.title = title.value;
    }
    if (sourceKind !== "tickets") {
      var checked = document.querySelectorAll("#after-list input:checked");
      if (checked.length) {
        payload.after = [];
        for (var i = 0; i < checked.length; i++) payload.after.push(checked[i].value);
      }
    }
    sending = true;
    syncValidity();
    showIntakeError("");
    fetch("/api/jobs", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        "X-Kiln-CSRF": body.getAttribute("data-csrf") || "",
      },
      body: JSON.stringify(payload),
    })
      .then(function (response) {
        return response.json().then(function (data) { return { ok: response.ok, data: data }; });
      })
      .then(function (result) {
        sending = false;
        syncValidity();
        if (!result.ok) {
          showIntakeError((result.data && result.data.error) || "Could not add the job.");
          return;
        }
        if (dryRun) {
          var pre = document.getElementById("intake-preview");
          if (pre) {
            pre.hidden = false;
            pre.textContent = (result.data && result.data.report) || "";
          }
          return;
        }
        var ids = (result.data && result.data.ids) || [];
        try { sessionStorage.setItem("kiln-fresh", JSON.stringify(ids)); } catch (err) { /* private mode */ }
        closeDrawer();
        location.reload();
      })
      .catch(function () {
        sending = false;
        syncValidity();
        showIntakeError("Could not add the job.");
      });
  }

  function applyLiveConfig(data) {
    var el = document.getElementById("config-error");
    if (el) {
      if (data && data.configError) {
        el.hidden = false;
        el.textContent = data.configError;
      } else {
        el.hidden = true;
        el.textContent = "";
      }
    }
    if (!data || !Array.isArray(data.repos)) return;
    paintRepos(data.repos);
  }

  function showFresh() {
    var raw = null;
    try { raw = sessionStorage.getItem("kiln-fresh"); } catch (err) { raw = null; }
    if (!raw) return;
    try { sessionStorage.removeItem("kiln-fresh"); } catch (err) { /* private mode */ }
    var ids = [];
    try { ids = JSON.parse(raw); } catch (err) { return; }
    if (!ids || !ids.length) return;
    for (var i = 0; i < ids.length; i++) {
      var card = document.getElementById("job-" + ids[i]);
      if (!card) continue;
      card.classList.add("fresh");
      if (i === 0 && card.scrollIntoView) card.scrollIntoView({ block: "nearest", inline: "center" });
    }
  }

  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!target || !target.closest) return;
    var option = target.closest(".combo [role='option']");
    if (option) {
      chooseComboOption(option.closest(".combo"), option);
      return;
    }
    var query = target.closest(".combo [role='combobox']");
    if (query) {
      openCombo(query.closest(".combo"), false);
      return;
    }
    if (!target.closest(".combo")) closeCombos();
    if (target.closest("#add-job")) {
      openIntake();
      return;
    }
    var sourceBtn = target.closest("#add-form [data-source]");
    if (sourceBtn) {
      setSource(sourceBtn.getAttribute("data-source") || "prompt");
      return;
    }
    var flowPick = target.closest("#workflow-pick [data-workflow]");
    if (flowPick) {
      var flows = document.querySelectorAll("#workflow-pick [data-workflow]");
      for (var f = 0; f < flows.length; f++) flows[f].setAttribute("aria-pressed", flows[f] === flowPick ? "true" : "false");
      var flowHost = document.getElementById("workflow-pick");
      if (flowHost) flowHost.setAttribute("data-workflow", flowPick.getAttribute("data-workflow") || "");
      syncValidity();
      return;
    }
    var pick = target.closest("#repo-pick .pick");
    if (pick) {
      var picks = document.querySelectorAll("#repo-pick .pick");
      for (var p = 0; p < picks.length; p++) picks[p].setAttribute("aria-pressed", picks[p] === pick ? "true" : "false");
      var repoBox = document.getElementById("repo-pick");
      if (repoBox) {
        repoBox.setAttribute("data-value", pick.getAttribute("data-repo") || "");
        repoBox.setAttribute("data-path", pick.getAttribute("data-path") || "");
        if (pick.hasAttribute("data-has-test")) repoBox.setAttribute("data-has-test", pick.getAttribute("data-has-test") || "");
        else repoBox.removeAttribute("data-has-test");
      }
      syncValidity();
      return;
    }
    var fsButton = target.closest(".fs-item, .fs-up, .fs-use");
    if (fsButton) {
      var next = fsButton.getAttribute("data-path") || "";
      if (fsButton.classList.contains("fs-use")) {
        ticketsDir = next;
        setPicked(next);
        syncValidity();
        return;
      }
      loadFs(next, false);
      return;
    }
    var viewButton = target.closest("#board-view button[data-view]");
    if (viewButton) {
      var chosen = viewButton.getAttribute("data-view") === "list" ? "list" : "columns";
      try { document.cookie = "kiln-board=" + chosen + "; path=/; max-age=31536000; SameSite=Lax"; } catch (err) { /* cookies off */ }
      location.reload();
      return;
    }
    if (target.closest("#nav-toggle")) {
      setNavCollapsed(!navCollapsed());
      return;
    }
    if (target.closest("#show-shortcuts")) {
      showShortcuts(true);
      return;
    }
    if (target.closest("#close-shortcuts")) {
      showShortcuts(false);
      return;
    }
    for (var b = 0; b < BULK.length; b++) {
      if (!target.closest("#" + BULK[b].id)) continue;
      if (bulkArmed === BULK[b].id) {
        bulkArmed = "";
        clearTimeout(bulkTimer);
        runBulk(BULK[b]);
      } else {
        bulkArmed = BULK[b].id;
        clearTimeout(bulkTimer);
        bulkTimer = setTimeout(function () { bulkArmed = ""; refreshBulk(); }, 6000);
        refreshBulk();
      }
      return;
    }
    if (target.closest("#done-more")) {
      doneAll = !doneAll;
      try { localStorage.setItem("kiln-done-all", doneAll ? "on" : "off"); } catch (err) { /* private mode */ }
      applyRepo();
      return;
    }
    if (target.closest("#compact")) {
      compact = !compact;
      try { localStorage.setItem("kiln-compact", compact ? "on" : "off"); } catch (err) { /* private mode */ }
      renderCompact();
      layout();
      return;
    }
    if (target.closest("#notify")) {
      var mode = notifyMode();
      if (mode === "unavailable" || mode === "blocked") return;
      if (mode === "on") {
        setNotifyPref("off");
        renderNotify();
        return;
      }
      if (mode === "off") {
        setNotifyPref("on");
        renderNotify();
        return;
      }
      askNotify();
      return;
    }
    var act = target.closest("[data-act]");
    if (act) {
      var name = act.getAttribute("data-act");
      var sheet = visibleSheet();
      if (!sheet || !name) return;
      if (name === "pr") {
        var url = sheet.getAttribute("data-pr");
        if (url) window.open(url, "_blank", "noopener");
        return;
      }
      var form = sheet.querySelector("form." + name);
      if (form && form.submit) form.submit();
      return;
    }
    var chip = target.closest(".repo-f");
    if (chip) {
      repo = chip.getAttribute("data-repo") || "";
      try {
        if (repo) localStorage.setItem("kiln-repo", repo);
        else localStorage.removeItem("kiln-repo");
      } catch (err) { /* private mode */ }
      applyRepo();
      return;
    }
    var flow = target.closest(".wf-f");
    if (flow) {
      workflow = flow.getAttribute("data-workflow") || "";
      try {
        if (workflow) localStorage.setItem("kiln-workflow", workflow);
        else localStorage.removeItem("kiln-workflow");
      } catch (err) { /* private mode */ }
      applyRepo();
      return;
    }
    if (target.closest("a[href]")) return;
    if (target.closest("[data-close]")) {
      closeDrawer();
      return;
    }
    var file = target.closest("button.file");
    if (file) {
      var fileSheet = file.closest(".sheet");
      if (!fileSheet) return;
      var buttons = fileSheet.querySelectorAll("button.file");
      for (var i = 0; i < buttons.length; i++) buttons[i].classList.toggle("on", buttons[i] === file);
      var doc = fileSheet.querySelector(".doc");
      if (doc) doc.scrollTop = 0;
      renderFile(fileSheet);
      return;
    }
    var card = target.closest(".card");
    if (card) openJob(card.getAttribute("data-job") || "");
  });

  // The sidebar collapses to an icon rail. The head script in serve-page.ts applies the saved choice before paint.
  function navCollapsed() {
    return document.documentElement.getAttribute("data-nav") === "collapsed";
  }
  function syncNavToggle() {
    var toggle = document.getElementById("nav-toggle");
    if (!toggle) return;
    var collapsed = navCollapsed();
    var label = collapsed ? "Expand sidebar" : "Collapse sidebar";
    toggle.setAttribute("aria-expanded", collapsed ? "false" : "true");
    toggle.setAttribute("aria-label", label);
    toggle.setAttribute("title", label + " ([)");
  }
  function setNavCollapsed(collapsed) {
    if (collapsed) document.documentElement.setAttribute("data-nav", "collapsed");
    else document.documentElement.removeAttribute("data-nav");
    try { localStorage.setItem("kiln-nav", collapsed ? "collapsed" : "open"); } catch (err) { /* private mode */ }
    syncNavToggle();
  }
  syncNavToggle();

  // Keyboard shortcuts. The list in the Shortcuts panel (SHORTCUTS_PANEL in serve-page.ts) must match.
  var chordUntil = 0;
  function typingTarget(el) {
    if (!el || !el.tagName) return false;
    var tag = el.tagName.toLowerCase();
    return tag === "input" || tag === "textarea" || tag === "select" || Boolean(el.isContentEditable);
  }
  function jobLinks() {
    return Array.prototype.slice.call(document.querySelectorAll(".board .card:not([hidden]):not(.beyond) .job-title, .pipeline-list .pl-row:not([hidden]):not(.beyond) .pl-title, .job:not([hidden]) .job-title, .in-list .in-link"));
  }
  function showShortcuts(open) {
    var panel = document.getElementById("shortcuts");
    if (!panel) return;
    panel.hidden = !open;
    if (open) {
      var close = document.getElementById("close-shortcuts");
      if (close) close.focus();
    } else {
      var opener = document.getElementById("show-shortcuts");
      if (opener) opener.focus();
    }
  }
  function handleShortcut(event) {
    if (event.metaKey || event.ctrlKey || event.altKey) return false;
    var panel = document.getElementById("shortcuts");
    var panelOpen = Boolean(panel) && !panel.hidden;
    if (event.key === "Escape" && panelOpen) { showShortcuts(false); return true; }
    if (typingTarget(event.target) || body.classList.contains("open")) return false;
    if (event.key === "?") { event.preventDefault(); showShortcuts(!panelOpen); return true; }
    if (panelOpen) return false;
    if (event.key === "[") { event.preventDefault(); setNavCollapsed(!navCollapsed()); return true; }
    var now = Date.now();
    if (chordUntil > now) {
      chordUntil = 0;
      var go = { p: "/", i: "/inbox", r: "/repos", h: "/history", t: "/triggers", s: "/settings" }[event.key];
      if (go) { event.preventDefault(); location.href = go; return true; }
      return false;
    }
    if (event.key === "g") { chordUntil = now + 1200; return true; }
    if (event.key === "j" || event.key === "k") {
      var links = jobLinks();
      if (links.length === 0) return false;
      var at = links.indexOf(document.activeElement);
      var next = event.key === "j" ? (at < 0 ? 0 : Math.min(at + 1, links.length - 1)) : (at < 0 ? links.length - 1 : Math.max(at - 1, 0));
      event.preventDefault();
      links[next].focus();
      return true;
    }
    return false;
  }

  document.addEventListener("keydown", function (event) {
    if (handleShortcut(event)) return;
    var keyTarget = event.target;
    if (keyTarget && keyTarget.getAttribute && keyTarget.getAttribute("role") === "combobox") {
      var combo = keyTarget.closest(".combo");
      var list = combo ? combo.querySelector("[role='listbox']") : null;
      var comboOpen = list && !list.hidden;
      if (combo && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
        event.preventDefault();
        if (!comboOpen) openCombo(combo, false);
        else setComboActive(combo, Number(combo.getAttribute("data-active") || "0") + (event.key === "ArrowDown" ? 1 : -1));
        return;
      }
      if (combo && event.key === "Enter") {
        event.preventDefault();
        if (comboOpen) {
          var choices = visibleOptions(combo);
          var index = Number(combo.getAttribute("data-active") || "0");
          if (choices[index]) chooseComboOption(combo, choices[index]);
        }
        return;
      }
      if (combo && event.key === "Escape" && comboOpen) {
        event.preventDefault();
        event.stopPropagation();
        closeCombo(combo);
        return;
      }
    }
    var filterBox = document.getElementById("job-filter");
    if (filterBox && event.key === "/" && !event.metaKey && !event.ctrlKey && !event.altKey) {
      var tag = keyTarget && keyTarget.tagName ? keyTarget.tagName.toLowerCase() : "";
      if (tag !== "input" && tag !== "textarea" && tag !== "select" && !(keyTarget && keyTarget.isContentEditable)) {
        event.preventDefault();
        filterBox.focus();
        return;
      }
    }
    if (event.key === "Escape" && keyTarget === filterBox && filterBox) {
      filterBox.value = "";
      applyJobFilter();
      filterBox.blur();
      return;
    }
    if (event.key === "Escape") closeDrawer();
    var el = event.target;
    if ((event.key === "Enter" || event.key === " ") && el && el.classList && el.classList.contains("card")) {
      event.preventDefault();
      openJob(el.getAttribute("data-job") || "");
    }
  });

  function stamp(ok) {
    localizeTimes(document);
    var el = document.getElementById("status");
    if (!el) return;
    if (!ok) {
      el.className = "status err";
      el.textContent = "Failed to fetch";
      return;
    }
    el.className = "status";
    var jobs = document.querySelectorAll(".job").length;
    el.textContent = jobs + (jobs === 1 ? " job · " : " jobs · ") + new Date().toLocaleTimeString();
  }

  function paintLiveness() {
    var stall = Number(body.getAttribute("data-stall") || "0");
    var quietAfter = Number(body.getAttribute("data-quiet") || "120000");
    var now = Date.now();
    var nodes = document.querySelectorAll(".liveness");
    for (var i = 0; i < nodes.length; i++) {
      var live = nodes[i];
      var card = live.closest("[data-activity]");
      if (!card) continue;
      if ((card.getAttribute("data-column") || "") !== "running") {
        live.hidden = true;
        continue;
      }
      var at = Date.parse(card.getAttribute("data-activity") || "");
      if (!isFinite(at)) continue;
      var age = now - at;
      var label = live.querySelector(".liveness-label");
      var dot = live.querySelector(".live-dot");
      live.classList.remove("working", "quiet", "stalled");
      live.hidden = false;
      if (stall > 0 && age > stall) {
        live.classList.add("stalled");
        if (label) label.textContent = "stalled";
        if (dot) dot.hidden = true;
      } else if (age > quietAfter) {
        var minutes = Math.max(2, Math.floor(age / 60000));
        live.classList.add("quiet");
        if (label) label.textContent = "quiet for " + minutes + "m";
        if (dot) dot.hidden = false;
      } else {
        live.classList.add("working");
        if (label) label.textContent = "Working";
        if (dot) dot.hidden = false;
      }
    }
  }

  var actionPending = false;
  var PENDING_LABEL = { approve: "Approving", reject: "Rejecting", revise: "Sending back", retry: "Retrying" };

  var swapping = false;

  function boardFocused() {
    var active = document.activeElement;
    return Boolean(active && board && active !== body && board.contains(active));
  }

  function sameCard(old, fresh) {
    var hidden = old.hidden;
    old.hidden = false;
    var same = old.outerHTML === fresh.outerHTML;
    old.hidden = hidden;
    return same;
  }

  // The pipeline updates in place: fetch the board, swap each column's cards
  // by id, then the counts, the status line, the sidebar badge, and the title.
  function swapBoard(rev) {
    if (swapping || !board || typeof DOMParser === "undefined") return;
    swapping = true;
    // Ask for this tab's own view, so a change of view in another tab cannot swap in the other one's markup.
    fetch("/" + (listMode ? "?view=list" : "?view=columns"), { cache: "no-store", headers: { Accept: "text/html" } })
      .then(function (response) {
        if (!response.ok) throw new Error("status");
        return response.text();
      })
      .then(function (html) {
        swapping = false;
        if (actionPending || boardFocused()) return;
        var next = new DOMParser().parseFromString(html, "text/html");
        var nextBoard = next.getElementById("board");
        if (!nextBoard) return;
        if (listMode && nextBoard.innerHTML !== boardHtml) {
          board.innerHTML = nextBoard.innerHTML;
          boardHtml = nextBoard.innerHTML;
        }
        var columns = listMode ? [] : nextBoard.querySelectorAll(".col");
        for (var i = 0; i < columns.length; i++) {
          var col = board.querySelector('.col[data-column="' + columns[i].getAttribute("data-column") + '"]');
          if (!col) continue;
          var fresh = columns[i].querySelectorAll(".card");
          var keep = {};
          var anchor = col.querySelector(".empty");
          for (var c = 0; c < fresh.length; c++) {
            keep[fresh[c].id] = true;
            var old = document.getElementById(fresh[c].id);
            var node = old && sameCard(old, fresh[c]) ? old : document.importNode(fresh[c], true);
            if (old && old !== node && old.parentNode) old.parentNode.removeChild(old);
            col.insertBefore(node, anchor);
          }
          var stale = col.querySelectorAll(".card");
          for (var k = 0; k < stale.length; k++) if (!keep[stale[k].id]) col.removeChild(stale[k]);
        }
        var status = document.getElementById("board-status");
        var nextStatus = next.getElementById("board-status");
        if (status && nextStatus) status.innerHTML = nextStatus.innerHTML;
        var strip = document.getElementById("stats-strip");
        var nextStrip = next.getElementById("stats-strip");
        if (strip && nextStrip) strip.innerHTML = nextStrip.innerHTML;
        var link = document.querySelector('.nav-link[href="/"]');
        var nextLink = next.querySelector('.nav-link[href="/"]');
        if (link && nextLink) link.innerHTML = nextLink.innerHTML;
        var n = Number(next.body.getAttribute("data-needs-you") || "0");
        body.setAttribute("data-needs-you", String(n));
        var nextRev = next.body.getAttribute("data-revision") || rev;
        if (nextRev) body.setAttribute("data-revision", nextRev);
        count = n;
        document.title = titleFor(n);
        note(n);
        applyRepo();
        paintLiveness();
        localizeTimes(document);
      })
      .catch(function () { swapping = false; });
  }

  function poll() {
    fetch("/api/jobs", { cache: "no-store", headers: { Accept: "application/json" } })
      .then(function (response) {
        if (!response.ok) throw new Error("status");
        return response.json();
      })
      .then(function (data) {
        applyLiveConfig(data);
        var rev = data && data.attention && data.attention.revision;
        var current = body.getAttribute("data-revision");
        var onBoard = body.getAttribute("data-section") === "pipeline";
        if (rev && current && rev !== current) {
          // A reload here would cancel the form post that is still on its way.
          if (actionPending) return;
          if (!onBoard) {
            location.reload();
            return;
          }
          swapBoard(rev);
        } else if (onBoard && board && board.querySelector('.col[data-column="running"] .card, .pl-row[data-column="running"]')) {
          // Running cards carry elapsed time and the newest note, so they refresh each poll.
          swapBoard(rev);
        }
        var toggle = document.getElementById("pause-toggle");
        var form = document.getElementById("pause-form");
        if (toggle && form && data && typeof data.paused === "boolean") {
          var pauseLabel = document.getElementById("pause-label");
          if (pauseLabel) pauseLabel.textContent = data.paused ? "Resume" : "Pause";
          toggle.setAttribute("aria-pressed", data.paused ? "true" : "false");
          form.setAttribute("action", data.paused ? "/api/resume" : "/api/pause");
          var label = document.getElementById("run-label");
          var dot = document.getElementById("run-dot");
          if (label) label.textContent = data.paused ? "Paused" : "Running";
          if (dot) dot.classList.toggle("paused", data.paused);
        }
        var spend = document.getElementById("spend");
        if (spend && data && data.spend) {
          var capText = data.spend.cap == null ? "no cap" : "$" + Number(data.spend.cap).toFixed(2);
          spend.textContent = "today " + data.spend.day + "  $" + Number(data.spend.usd).toFixed(2) + " / " + capText;
          var capNote = document.getElementById("cap-note");
          if (capNote) {
            var blocked = data.spend.blocked === true || (data.spend.cap != null && Number(data.spend.usd) >= Number(data.spend.cap));
            capNote.hidden = !blocked;
          }
        }
        stamp(true);
        paintLiveness();
      })
      .catch(function () { stamp(false); });
  }

  var promptBox = document.getElementById("prompt-text");
  if (promptBox) {
    promptBox.addEventListener("input", function () {
      if (titleDirty || sourceKind !== "prompt") return;
      var input = document.getElementById("job-title");
      if (input) input.value = titleFromPrompt(promptBox.value);
    });
  }
  var titleInput = document.getElementById("job-title");
  if (titleInput) titleInput.addEventListener("input", function () { titleDirty = true; });
  var jiraKey = document.getElementById("jira-key");
  if (jiraKey) jiraKey.addEventListener("input", function () { syncValidity(); });
  document.addEventListener("input", function (event) {
    var field = event.target;
    if (!field || !field.getAttribute) return;
    if (field.getAttribute("role") === "combobox") {
      openCombo(field.closest(".combo"), true);
      return;
    }
    if (field.id === "job-filter") {
      applyJobFilter();
      return;
    }
    if (field.id === "prompt-text" || field.id === "workflow") syncValidity();
  });
  function intakeFieldName(target) {
    if (!target || !target.closest || !target.closest("#add-form")) return "";
    if (target.id === "prompt-text") return "prompt";
    if (target.id === "jira-key") return "jira";
    if (target.id === "workflow" || target.closest("#workflow-pick")) return "workflow";
    if (target.id === "repo-pick-query" || target.closest("#repo-pick")) return "repo";
    if (target.closest("#browser-field")) return "source";
    return "";
  }

  document.addEventListener("focusout", function (event) {
    var name = intakeFieldName(event.target);
    if (!name) return;
    var next = event.relatedTarget;
    var stay = { prompt: "#prompt-text", jira: "#jira-key", workflow: "#workflow-field", repo: "#repo-field", source: "#browser-field" };
    if (next && next.closest && next.closest(stay[name])) return;
    intakeTouched[name] = true;
    syncValidity();
  });
  document.addEventListener("focusin", function (event) {
    var field = event.target;
    if (!field || !field.getAttribute || field.getAttribute("role") !== "combobox") return;
    openCombo(field.closest(".combo"), false);
    if (field.select) field.select();
  });
  document.addEventListener("change", function (event) {
    var field = event.target;
    if (field && field.id === "workflow") syncValidity();
  });
  var addForm = document.getElementById("add-form");
  if (addForm) addForm.addEventListener("submit", function (event) {
    event.preventDefault();
    submitIntake(false);
  });
  var previewBtn = document.getElementById("preview-job");
  if (previewBtn) previewBtn.addEventListener("click", function () { submitIntake(true); });
  function readSeen() {
    try {
      var raw = localStorage.getItem("kiln-seen");
      var parsed = raw ? JSON.parse(raw) : {};
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (err) {
      return {};
    }
  }

  function writeSeen(map) {
    try { localStorage.setItem("kiln-seen", JSON.stringify(map)); } catch (err) { /* private mode */ }
  }

  function paintCount(node, count) {
    if (!node) return;
    if (!count) {
      node.hidden = true;
      node.textContent = "";
      return;
    }
    node.hidden = false;
    node.textContent = count === 1 ? "1 change since you last looked" : count + " changes since you last looked";
  }

  function paintUnseen() {
    var seen = readSeen();
    var params = [];
    for (var id in seen) {
      if (!Object.prototype.hasOwnProperty.call(seen, id)) continue;
      if (typeof seen[id] !== "string" || !seen[id]) continue;
      params.push("seen=" + encodeURIComponent(id + "|" + seen[id]));
    }
    fetch("/api/unseen" + (params.length ? "?" + params.join("&") : ""), { cache: "no-store", headers: { Accept: "application/json" } })
      .then(function (response) { return response.ok ? response.json() : null; })
      .then(function (data) {
        if (!data) return;
        var counts = {};
        var jobs = data.jobs || [];
        for (var i = 0; i < jobs.length; i++) counts[jobs[i].jobId] = jobs[i].count;
        var nodes = document.querySelectorAll("[data-unseen-for]");
        for (var n = 0; n < nodes.length; n++) paintCount(nodes[n], counts[nodes[n].getAttribute("data-unseen-for")] || 0);
      })
      .catch(function () { /* the list still works without the badge */ });
  }

  showFresh();
  syncValidity();
  renderCompact();
  renderNotify();
  try {
    var bulkDone = sessionStorage.getItem("kiln-bulk-note");
    if (bulkDone) { sessionStorage.removeItem("kiln-bulk-note"); bulkNote(bulkDone); }
  } catch (err) { /* private mode */ }
  var filterStart = document.getElementById("job-filter");
  if (filterStart) {
    try { filterStart.value = sessionStorage.getItem("kiln-job-filter") || ""; } catch (err) { filterStart.value = ""; }
    applyJobFilter();
  }
  applyRepo();
  stamp(true);
  paintUnseen();
  try {
    var open = localStorage.getItem("kiln-drawer");
    if (open) openJob(open);
  } catch (err) { /* private mode */ }
  // The React shell's Add job button lands here: open the intake drawer, then drop the flag so a reload does not reopen it.
  if (typeof location !== "undefined" && /[?&]add=1(&|$)/.test(location.search) && document.getElementById("intake")) {
    openIntake();
    try { history.replaceState(null, "", location.pathname + location.hash); } catch (err) { /* old browser */ }
  }
  // Approve, reject, revise, and retry are plain form posts, and the server
  // takes a moment to answer. Mark the clicked button busy and lock the rest
  // of its row, so the click is seen and a second one cannot post twice.
  document.addEventListener("submit", function (event) {
    var form = event.target;
    if (!form || !form.classList || !form.classList.contains("act")) return;
    if (form.getAttribute("data-pending") === "true") {
      event.preventDefault();
      return;
    }
    form.setAttribute("data-pending", "true");
    actionPending = true;
    var button = form.querySelector("button");
    var kind = "";
    for (var name in PENDING_LABEL) if (form.classList.contains(name)) kind = name;
    if (button) {
      button.setAttribute("data-label", button.textContent || "");
      button.setAttribute("aria-busy", "true");
      button.textContent = (PENDING_LABEL[kind] || button.textContent || "Working") + "\u2026";
    }
    // After this event, or the browser may drop the submit and the note.
    setTimeout(function () {
      var row = (form.closest && form.closest(".d-actions")) || form;
      var controls = row.querySelectorAll("button, input");
      for (var i = 0; i < controls.length; i += 1) {
        if (controls[i].tagName === "INPUT") controls[i].readOnly = true;
        else controls[i].disabled = true;
      }
    }, 0);
  });
  // Coming back with the back button restores the page as it was left.
  if (typeof window !== "undefined" && window.addEventListener) {
    window.addEventListener("pageshow", function (event) {
      if (!event.persisted) return;
      actionPending = false;
      var forms = document.querySelectorAll('form.act[data-pending="true"]');
      for (var i = 0; i < forms.length; i += 1) {
        forms[i].removeAttribute("data-pending");
        var row = (forms[i].closest && forms[i].closest(".d-actions")) || forms[i];
        var controls = row.querySelectorAll("button, input");
        for (var k = 0; k < controls.length; k += 1) {
          controls[k].disabled = false;
          controls[k].readOnly = false;
          if (controls[k].getAttribute("aria-busy") === "true") {
            controls[k].removeAttribute("aria-busy");
            controls[k].textContent = controls[k].getAttribute("data-label") || controls[k].textContent;
          }
        }
      }
    });
  }

  paintLiveness();
  poll();
  setInterval(poll, 3000);
})();
