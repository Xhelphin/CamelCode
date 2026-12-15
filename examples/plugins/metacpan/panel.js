// Runs inside the panel's sandboxed frame. `camelcode` is the only bridge to the IDE.
const out = document.getElementById("out");
const q = document.getElementById("q");

const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  for (const k of kids) e.append(k);
  return e;
};
const link = (text, onClick) => el("button", { className: "link", type: "button", textContent: text, onclick: onClick });
const lookup = (name) => camelcode.postMessage({ type: "lookup", name });

document.getElementById("search").addEventListener("submit", (e) => {
  e.preventDefault();
  if (q.value.trim()) lookup(q.value.trim());
});

camelcode.onMessage((msg) => {
  if (msg.type === "empty") return;
  if (msg.name) q.value = msg.name;
  if (msg.type === "loading") {
    out.replaceChildren(el("p", { className: "muted" }, el("span", { className: "spinner" }), `Looking up ${msg.name}…`));
  } else if (msg.type === "error") {
    out.replaceChildren(el("p", { className: "error", textContent: `Could not look up ${msg.name}: ${msg.message}` }));
  } else if (msg.type === "module") {
    const i = msg.info;
    q.value = i.name;
    if (i.missing) {
      out.replaceChildren(el("p", { className: "muted", textContent: `${i.name} is not on CPAN. It may be a local module in your project or @INC.` }));
      return;
    }
    const meta = el("dl", { className: "meta" });
    for (const [k, v] of [["Version", i.version], ["Distribution", i.distribution], ["Author", i.author], ["Released", i.date]]) {
      if (v) meta.append(el("dt", { textContent: k }), el("dd", { textContent: v }));
    }
    const parts = [
      el("h1", { textContent: i.name }),
      el("div", { className: "muted", textContent: i.abstract || "No abstract." }),
      meta,
      link("Open documentation on metacpan.org ↗", () => camelcode.executeCommand("open", i.url)),
    ];
    if (i.deps.length) {
      parts.push(el("h2", { textContent: `Requires (${i.deps.length})` }));
      parts.push(el("ul", {}, ...i.deps.map((d) => el("li", {}, link(d.module, () => lookup(d.module)), el("span", { className: "muted", textContent: d.version && d.version !== "0" ? d.version : "" })))));
    }
    out.replaceChildren(...parts);
  }
});
