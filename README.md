# 🚀 RSS Proxy Server

A lightweight, self-hosted **RSS proxy** that fetches, caches, and serves multiple RSS feeds.  
Ideal for preventing **502 errors**, ensuring **stable RSS delivery**, and **rehosting unreliable feeds**.

## 🎯 Features

- 📡 Fetch & cache multiple RSS feeds
- 🚀 Serve cached feeds via API (`/rss/:feedName`)
- 🔄 Auto-refresh feeds every 5 minutes
- 🛠 Uses PM2 for background execution
- 💡 Easy to deploy and run

## 📥 Installation

### 1️⃣ Clone the Repository

```sh
git clone https://github.com/YOUR-USERNAME/rss-proxy-server.git
cd rss-proxy-server
```

### 2️⃣ Install Dependencies

Use Node 26 LTS. The tested patch is pinned in `.nvmrc`. Production needs only runtime packages. Use `npm ci --omit=dev --ignore-scripts` for that installation.

```sh
npm ci --ignore-scripts
npm test
```

### 3️⃣ Add RSS Feeds

Edit feeds.json to include your RSS sources:

```json
{
  "feeds": [
    { "name": "Feed1", "url": "https://original-rss-feed-url1.com/rss" },
    { "name": "Feed2", "url": "https://original-rss-feed-url2.com/rss" },
    { "name": "Feed3", "url": "https://original-rss-feed-url3.com/rss" }
  ]
}
```

### 4️⃣ Start the Server

```sh
node server.js
```

Set `PORT` to override the default 3000. Start the service from a directory containing your own `feeds.json` and writable `rss-cache/`. Keep these files outside the release when deploying a new version. Keep the same working directory on restart and configure persistence for this app through your supervisor. When using PM2, pin this app's interpreter to an absolute Node binary path.

For example, start from a persistent directory with the release installed separately.

```sh
cd /srv/rss/data
PORT=3000 /opt/node/bin/node /srv/rss/current/server.js
```

Restart the RSS process after editing `feeds.json`. The server loads the configured names at startup and listens immediately. Cached feeds remain available during an upstream outage. An existing cache is served immediately on restart. Without a cache the feed returns 404 until its first successful fetch. Each refresh allows 15 seconds, up to five redirects and 8 MiB per feed. Use UTF-8 XML without a DTD. A failed refresh keeps the previous XML. Only configured names are served.

Once running, access your feeds at:

```
http://your-server-ip:3000/rss/Feed1
http://your-server-ip:3000/rss/Feed2
http://your-server-ip:3000/rss/Feed3
```

### 🛠 Nginx Reverse Proxy (Optional)

If deploying on a domain, set up an Nginx proxy:

```
server {
listen 80;
server_name rss.yourdomain.com;

    location / {
        proxy_pass http://localhost:3000;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
    }

}
```

Then restart Nginx:

```sh
sudo systemctl restart nginx
```

## 🏆 Contributing

Feel free to fork the repo, create a pull request, or open an issue.
Help make this RSS proxy even better! 🚀
