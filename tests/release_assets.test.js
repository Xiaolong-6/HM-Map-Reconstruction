const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { version } = require("../package.json");

test("the entry page loads scripts and styles from the same release", () => {
  const root = path.join(__dirname, "..");
  const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
  const urls = Array.from(html.matchAll(/<(?:script|link)\b[^>]*?\b(?:src|href)=["']([^"']+)["']/gi), match => match[1]);
  const files = urls.map(url => {
    const [file, query] = url.split("?");
    assert.equal(query, "v=" + version, url);
    assert.ok(fs.existsSync(path.join(root, file)), file);
    return file;
  });
  assert.ok(files.includes("styles.css"));
  assert.ok(files.includes("src/app.js"));
  const app = fs.readFileSync(path.join(root, "src/app.js"), "utf8");
  assert.equal(app.match(/const appVersion = "([^"]+)"/)?.[1], version);
});
