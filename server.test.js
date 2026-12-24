const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { once } = require("node:events");
const { createProxy, startServer } = require("./server");

const good = '<?xml version="1.0"?><rss version="2.0"><channel><title>Test 🐦</title></channel></rss>';
const old = "<feed><title>Old</title></feed>";
const host = "127.0.0.1";

async function fixture(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "feed-test-"));
  const cache = path.join(directory, "rss-cache");
  await fs.mkdir(cache);
  const file = path.join(cache, "test.xml");
  await fs.writeFile(file, old);
  let upstream = (req, res) => res.end(good);
  const source = http.createServer((req, res) => upstream(req, res));
  source.listen(0, host);
  await once(source, "listening");
  const url = "http://" + host + ":" + source.address().port + "/source";
  async function configure(feeds) {
    await fs.writeFile(path.join(directory, "feeds.json"), JSON.stringify({ feeds }));
  }
  await configure([{ name: "test", url }]);
  let stopped = 0;
  const schedule = (pattern) => {
    assert.equal(pattern, "*/5 * * * *");
    return { stop() { stopped++; } };
  };
  const options = { directory, host, port: 0, schedule };
  t.after(async () => {
    source.closeAllConnections();
    source.close();
    await fs.rm(directory, { recursive: true, force: true });
  });
  return {
    options, file, cache, configure, url, stopped: () => stopped,
    respond(fn) { upstream = fn; },
  };
}

async function launch(f) {
  const { server, ...rest } = await startServer(f.options);
  return {
    ...rest,
    get(name) { return fetch("http://" + host + ":" + server.address().port + "/rss/" + name); },
    close() { return new Promise((resolve) => server.close(resolve)); },
  };
}

test("cached XML available before upstream responds, concurrent refresh coalesced", async (t) => {
  const f = await fixture(t);
  let release;
  const waiting = new Promise((resolve) => { release = resolve; });
  let calls = 0;
  f.respond((req, res) => { calls++; release(res); });
  const api = await launch(f);
  try {
    const pending = await waiting;
    assert.equal(api.refresh(), api.initial);
    assert.equal(await (await api.get("test")).text(), old);
    pending.end(good);
    assert.equal(await api.initial, 0);
    assert.equal(calls, 1);
    const r = await api.get("test?arg=value");
    assert.equal(r.status, 200);
    assert.match(r.headers.get("content-type"), /^application\/xml/);
    assert.equal(await r.text(), good);
    await fs.writeFile(path.join(f.cache, "removed.xml"), old);
    for (const [name, status] of [["removed",404],["missing",404],["..%2Fbad",400],["bad%5Cname",400],["%zz",400]]) {
      assert.equal((await api.get(name)).status, status);
    }
  } finally { await api.close(); }
  assert.equal(f.stopped(), 1);
});

test("bad response, malformed XML, HTML, oversize and timeout preserve cache, redirect recovers", async (t) => {
  const f = await fixture(t);
  const { refresh } = await createProxy({ ...f.options, maxBytes: 256, timeout: 1000 });
  for (const body of ["<rss><channel>", "<rss/><rss/>", "<rss><channel></rss>", "<html/>", "<!DOCTYPE rss><rss/>", "<rss>" + "x".repeat(300) + "</rss>"]) {
    f.respond((req, res) => res.end(body));
    assert.equal(await refresh(), 1);
    assert.equal(await fs.readFile(f.file, "utf8"), old);
  }
  f.respond((req, res) => res.writeHead(502).end());
  assert.equal(await refresh(), 1);
  f.respond(() => {});
  assert.equal(await refresh(), 1);
  assert.equal(await fs.readFile(f.file, "utf8"), old);
  f.respond((req, res) => req.url === "/source"
    ? res.writeHead(302, { location: "/new" }).end()
    : res.end(good));
  assert.equal(await refresh(), 0);
  assert.equal(await fs.readFile(f.file, "utf8"), good);
  assert.deepEqual(await fs.readdir(f.cache), ["test.xml"]);
});

test("Atom prefixes are arbitrary and failures log safe diagnostics", async (t) => {
  const f = await fixture(t);
  const atom = '<a:feed xmlns:a="http://www.w3.org/2005/Atom"><a:title>News</a:title></a:feed>';
  const errors = [];
  t.mock.method(console, "error", (line) => errors.push(line));
  await f.configure([{ name: "test", url: f.url + "?access=private-value" }]);
  const { refresh } = await createProxy(f.options);
  f.respond((req, res) => res.end(atom));
  assert.equal(await refresh(), 0);
  f.respond((req, res) => res.writeHead(503).end());
  assert.equal(await refresh(), 1);
  f.respond((req, res) => res.end("<rss><channel>private-value"));
  assert.equal(await refresh(), 1);
  assert.equal(await fs.readFile(f.file, "utf8"), atom);
  assert.match(errors.join("\n"), /feed="test" reason=HTTP 503/);
  assert.match(errors.join("\n"), /feed="test" reason=Invalid feed XML/);
  assert.doesNotMatch(errors.join("\n"), /private-value|127\.0\.0\.1/);
});

test("restarts serve last good cache when the upstream fails", async (t) => {
  const f = await fixture(t);
  for (let i = 0; i < 3; i++) {
    if (i) f.respond((req, res) => res.writeHead(503).end());
    const api = await launch(f);
    try {
      assert.equal(await api.initial, i ? 1 : 0);
      assert.equal(await (await api.get("test")).text(), good);
    } finally { await api.close(); }
  }
  assert.equal(f.stopped(), 3);
});

test("invalid and duplicate feed names rejected before any write", async (t) => {
  const f = await fixture(t);
  for (const names of [["../escape"],["test","test"],[""]]) {
    await f.configure(names.map((name) => ({ name, url: f.url })));
    await assert.rejects(createProxy(f.options), /feed name/);
  }
});

test("the real scheduler releases its task on server shutdown", async (t) => {
  const cron = require("node-cron");
  const f = await fixture(t);
  delete f.options.schedule;
  const before = cron.getTasks().size;
  const api = await launch(f);
  try {
    assert.equal(await api.initial, 0);
    assert.equal(cron.getTasks().size, before + 1);
  } finally {
    await api.close();
  }
  assert.equal(cron.getTasks().size, before);
});
