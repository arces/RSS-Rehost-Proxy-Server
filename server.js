const express = require("express");
const axios = require("axios");
const fs = require("node:fs/promises");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { once } = require("node:events");
const cron = require("node-cron");
const sax = require("sax");

function validName(name) {
  return typeof name === "string" && name.length > 0 && !/[\\/\0]/.test(name);
}

function validateFeed(bytes) {
  const parser = sax.parser(true, { strictEntities: true });
  let root;
  parser.ondoctype = () => { throw new Error("Unsupported document type"); };
  parser.onopentag = ({ name }) => { root ??= name; };
  parser.write(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).close();
  if (!["rss", "feed", "rdf:RDF", "atom:feed"].includes(root)) {
    throw new Error("Unexpected feed format");
  }
}

async function createProxy({
  directory = process.cwd(),
  timeout = 15000,
  maxBytes = 8 * 1024 * 1024,
} = {}) {
  const cache = path.join(directory, "rss-cache");
  const { feeds } = JSON.parse(await fs.readFile(path.join(directory, "feeds.json"), "utf8"));
  const names = new Set(feeds.map((feed) => feed.name));
  if (names.size !== feeds.length || !feeds.every((feed) => validName(feed.name))) {
    throw new Error("Invalid or duplicate feed name");
  }
  await fs.mkdir(cache, { recursive: true });
  const file = (name) => path.join(cache, name + ".xml");

  async function update(feed) {
    const { data } = await axios.get(feed.url, {
      responseType: "arraybuffer",
      headers: { "User-Agent": "RSS-Proxy/1.0" },
      signal: AbortSignal.timeout(timeout),
      timeout,
      maxContentLength: maxBytes,
      maxRedirects: 5,
    });
    validateFeed(data);
    const temp = path.join(cache, randomUUID() + ".tmp");
    try {
      await fs.writeFile(temp, data, { flag: "wx" });
      await fs.rename(temp, file(feed.name));
    } finally {
      await fs.rm(temp, { force: true });
    }
  }

  let running;
  function refresh() {
    if (!running) {
      running = Promise.allSettled(feeds.map(update)).then((results) => {
        const failed = results.filter((result) => result.status === "rejected").length;
        const message = "[RSS] " + new Date().toISOString() +
          " updated=" + (feeds.length - failed) + " failed=" + failed;
        if (failed) console.error(message);
        else console.log(message);
        return failed;
      }).finally(() => { running = undefined; });
    }
    return running;
  }

  const app = express();
  app.disable("x-powered-by");
  app.set("query parser", false);
  app.get("/rss/:feedName", async (req, res) => {
    const { feedName } = req.params;
    if (!validName(feedName)) return res.status(400).send("Invalid feed name");
    if (!names.has(feedName)) return res.status(404).send("RSS Feed not found");
    try {
      const data = await fs.readFile(file(feedName));
      res.type("application/xml").send(data);
    } catch (err) {
      if (err.code === "ENOENT") return res.status(404).send("RSS Feed not found");
      res.status(500).send("Internal Server Error");
    }
  });
  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    res.sendStatus(err.status === 400 ? 400 : 500);
  });
  return { app, refresh };
}

async function startServer({
  port = Number(process.env.PORT || 3000),
  host,
  schedule = cron.schedule,
  ...options
} = {}) {
  const { app, refresh } = await createProxy(options);
  const server = app.listen(port, host);
  await once(server, "listening");
  console.log("[RSS] listening on " + server.address().port);
  // A slow upstream must never delay access to a restored cache.
  const task = schedule("*/5 * * * *", () => { void refresh(); });
  server.once("close", () => task.stop());
  const initial = refresh();
  return { server, initial, refresh };
}

module.exports = { createProxy, startServer };

if (require.main === module) {
  startServer().catch(() => {
    console.error("[RSS] Startup failed. Check feeds.json, cache access and port.");
    process.exit(1);
  });
}
