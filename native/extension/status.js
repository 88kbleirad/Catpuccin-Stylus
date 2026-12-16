// The status page: what the background context knows — the native host, the state of the
// daemon's view it last painted, and the per-tab record of inserted sheets. It asks the
// background over runtime messaging (an extension page never travels the native port) and
// renders the same report the debug hook returns, so the visible surface and the gate see
// one object.
const ROWS = [
  ["flavour", (report) => report.flavor],
  ["accent", (report) => report.accent],
  ["native host", (report) => `${report.host} — ${report.connected ? "connected" : "not connected"}`],
  ["reconnections", (report) => report.reconnects],
  ["generation", (report) => report.generation ?? "—"],
  ["revision", (report) => report.revision ?? "—"],
  ["policy", (report) => (report.policy ? `generic fallback ${report.policy.genericFallback}, experimental adapters ${report.policy.experimentalAdapters}` : "—")],
  [
    "host access",
    (report) =>
      report.permissions
        ? `${report.permissions.granted.length} granted of ${report.permissions.declared.length} declared pattern(s)` +
          (report.permissions.optional.length ? `; opt-in ${report.permissions.optional.join(", ")}` : "")
        : "—",
  ],
  ["stylesheets pushed", (report) => report.styles],
  ["generic fallback", (report) => (report.generic ? "pushed" : "not pushed")],
  ["excluded domains", (report) => (report.exclusions.length ? report.exclusions.join(", ") : "—")],
];

const cell = (text) => {
  const td = document.createElement("td");
  const code = document.createElement("code");
  code.textContent = String(text);
  td.append(code);
  return td;
};

const render = (report) => {
  // The title is the page's own summary of what it rendered, which is also the one surface a
  // tool without access to an extension page can read.
  document.title = `Catppuccin Stylus — ${report.flavor}${report.lastError ? " — needs attention" : ""}`;
  const body = document.getElementById("report");
  body.replaceChildren();
  for (const [label, read] of ROWS) {
    const row = document.createElement("tr");
    const head = document.createElement("th");
    head.textContent = label;
    row.append(head, cell(read(report) ?? "—"));
    body.append(row);
  }

  const error = document.getElementById("error");
  if (report.lastError) {
    error.hidden = false;
    error.textContent = `${report.lastError.context}: ${report.lastError.reason}`;
  } else {
    error.hidden = true;
    error.textContent = "";
  }

  const tabs = document.getElementById("tabs");
  tabs.replaceChildren();
  if (!report.tabs.length) {
    const row = document.createElement("tr");
    const empty = cell("no sheet inserted in this session");
    empty.colSpan = 5;
    row.append(empty);
    tabs.append(row);
    return;
  }
  for (const tab of report.tabs) {
    const row = document.createElement("tr");
    row.append(cell(tab.tabId), cell(tab.flavor), cell(tab.slug), cell(tab.bytes), cell(tab.inserts));
    tabs.append(row);
  }
};

const refresh = async () => {
  const reply = await browser.runtime.sendMessage({ type: "status" });
  if (!reply?.report) return;
  render(reply.report);
};

// The opt-in: everything outside the collection's own adapters needs this permission, and
// asking for it is a user gesture on this page, never something the extension does by itself.
const grant = document.getElementById("grant");
const access = document.getElementById("access");
const describe = (report) => {
  const optional = report?.permissions?.optional ?? [];
  const granted = report?.permissions?.granted ?? [];
  const wanted = optional.filter((pattern) => !granted.includes(pattern));
  return wanted.length ? `not granted: ${wanted.join(", ")}` : "every declared pattern is granted";
};
grant.addEventListener("click", async () => {
  // Read the declaration synchronously so request() retains the click's user gesture.
  const optional = browser.runtime.getManifest().optional_host_permissions ?? [];
  if (!optional.length) {
    access.textContent = "this build declares no optional host permission";
    return;
  }
  const granted = await browser.permissions.request({ origins: optional });
  access.textContent = granted ? `granted: ${optional.join(", ")}` : `not granted: ${optional.join(", ")}`;
  await refresh();
});

refresh()
  .then(async () => {
    const reply = await browser.runtime.sendMessage({ type: "status" });
    if (reply?.report) access.textContent = describe(reply.report);
  })
  .catch(() => {});
setInterval(refresh, 1000);
